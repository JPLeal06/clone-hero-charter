using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

class CloneHeroCharterApp
{
    private static volatile bool running = true;
    private static volatile bool clientConnected = false;
    private static volatile bool busyDialog = false;
    private static long lastPingTicks = DateTime.UtcNow.Ticks;
    private static string lastYtAudioPath = null;
    private static string ytDlpPath = null;
    private static string cloneHeroSongsDir = null;
    private static readonly object stateLock = new object();
    private static readonly Dictionary<string, string[]> pendingSaves = new Dictionary<string, string[]>();

    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        ytDlpPath = FindYtDlp();
        cloneHeroSongsDir = FindCloneHeroSongs();

        TcpListener listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        int port = ((IPEndPoint)listener.LocalEndpoint).Port;
        string url = "http://127.0.0.1:" + port + "/";

        // Self-test mode: verify server starts and responds without launching GUI browser
        bool headlessTest = false;
        foreach (string a in args)
        {
            if (a == "--headless-test") headlessTest = true;
        }

        Thread acceptThread = new Thread(delegate ()
        {
            while (running)
            {
                try
                {
                    TcpClient client = listener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(delegate (object state)
                    {
                        HandleClient((TcpClient)state);
                    }, client);
                }
                catch
                {
                    if (!running) break;
                }
            }
        });
        acceptThread.IsBackground = true;
        acceptThread.Start();

        if (headlessTest)
        {
            Console.WriteLine("PORT=" + port);
            Console.WriteLine("URL=" + url);
            Console.Out.Flush();
            Thread.Sleep(4000);
            running = false;
            try { listener.Stop(); } catch { }
            return;
        }

        Process appProc = LaunchAppWindow(url);

        // Wait while app window is open (using heartbeat + process fallback)
        DateTime startTime = DateTime.UtcNow;
        while (running)
        {
            Thread.Sleep(1000);

            if (busyDialog)
            {
                Interlocked.Exchange(ref lastPingTicks, DateTime.UtcNow.Ticks);
                continue;
            }

            long lastTicks = Interlocked.Read(ref lastPingTicks);
            double sincePing = (DateTime.UtcNow - new DateTime(lastTicks, DateTimeKind.Utc)).TotalSeconds;
            double sinceStart = (DateTime.UtcNow - startTime).TotalSeconds;

            if (clientConnected && sincePing > 18)
            {
                running = false;
                break;
            }
            if (!clientConnected && sinceStart > 60)
            {
                running = false;
                break;
            }
            if (appProc != null && appProc.HasExited && sincePing > 10)
            {
                running = false;
                break;
            }
        }

        try { listener.Stop(); } catch { }
        CleanupTempAudio();
    }

    static Process LaunchAppWindow(string url)
    {
        string profileDir = Path.Combine(Path.GetTempPath(), "CloneHeroCharterProfile");
        try { Directory.CreateDirectory(profileDir); } catch { }

        string[] candidates = new string[]
        {
            @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            @"C:\Program Files\Google\Chrome\Application\chrome.exe",
            @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
        };

        string browserPath = null;
        foreach (string c in candidates)
        {
            if (File.Exists(c))
            {
                browserPath = c;
                break;
            }
        }

        if (browserPath != null)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = browserPath;
                psi.Arguments = "--app=" + url + " --window-size=1280,860 --user-data-dir=\"" + profileDir + "\" --no-first-run --no-default-browser-check";
                psi.UseShellExecute = false;
                return Process.Start(psi);
            }
            catch { }
        }

        try
        {
            ProcessStartInfo fallback = new ProcessStartInfo();
            fallback.FileName = url;
            fallback.UseShellExecute = true;
            return Process.Start(fallback);
        }
        catch (Exception ex)
        {
            MessageBox.Show("Erro ao abrir janela do app: " + ex.Message, "Clone Hero Charter", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return null;
        }
    }

    static void HandleClient(TcpClient client)
    {
        try
        {
            using (client)
            using (NetworkStream stream = client.GetStream())
            {
                stream.ReadTimeout = 60000;
                stream.WriteTimeout = 60000;

                // Read HTTP headers byte by byte until \r\n\r\n
                List<byte> headerBytes = new List<byte>();
                int b;
                int state = 0;
                while ((b = stream.ReadByte()) != -1)
                {
                    headerBytes.Add((byte)b);
                    if (headerBytes.Count > 65536) return;
                    if ((state == 0 || state == 2) && b == '\r') state++;
                    else if ((state == 1 || state == 3) && b == '\n') state++;
                    else state = (b == '\r') ? 1 : 0;
                    if (state == 4) break;
                }

                if (headerBytes.Count == 0) return;

                string headerText = Encoding.ASCII.GetString(headerBytes.ToArray());
                string[] lines = headerText.Split(new string[] { "\r\n" }, StringSplitOptions.None);
                if (lines.Length == 0) return;

                string[] reqParts = lines[0].Split(' ');
                if (reqParts.Length < 2) return;

                string method = reqParts[0].ToUpperInvariant();
                string rawPath = reqParts[1];
                int qIdx = rawPath.IndexOf('?');
                string path = (qIdx >= 0) ? rawPath.Substring(0, qIdx) : rawPath;

                int contentLength = 0;
                string saveIdHeader = "";
                for (int i = 1; i < lines.Length; i++)
                {
                    string line = lines[i];
                    if (line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase))
                    {
                        int parsed;
                        if (int.TryParse(line.Substring(15).Trim(), out parsed) && parsed >= 0)
                        {
                            contentLength = parsed;
                        }
                    }
                    else if (line.StartsWith("X-Save-Id:", StringComparison.OrdinalIgnoreCase))
                    {
                        saveIdHeader = line.Substring(10).Trim();
                    }
                }

                // Cap payload at 220 MB for large lossless WAV files
                if (contentLength > 230686720)
                {
                    SendJson(stream, 413, "{\"ok\":false,\"error\":\"Arquivo muito grande (limite 220 MB).\"}");
                    return;
                }

                byte[] body = new byte[0];
                if (contentLength > 0)
                {
                    body = new byte[contentLength];
                    int offset = 0;
                    while (offset < contentLength)
                    {
                        int read = stream.Read(body, offset, contentLength - offset);
                        if (read <= 0) break;
                        offset += read;
                    }
                }

                // Mark activity
                Interlocked.Exchange(ref lastPingTicks, DateTime.UtcNow.Ticks);

                if (method == "GET")
                {
                    HandleGet(stream, path);
                }
                else if (method == "POST")
                {
                    HandlePost(stream, path, body, saveIdHeader);
                }
                else
                {
                    SendBytes(stream, 405, "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Method Not Allowed"));
                }
            }
        }
        catch { }
    }

    static void HandleGet(NetworkStream stream, string path)
    {
        if (path == "/" || path == "/index.html")
        {
            clientConnected = true;
            ServeResource(stream, "index.html", "text/html; charset=utf-8");
        }
        else if (path == "/style.css")
        {
            ServeResource(stream, "style.css", "text/css; charset=utf-8");
        }
        else if (path == "/audioAnalyzer.js")
        {
            ServeResource(stream, "audioAnalyzer.js", "application/javascript; charset=utf-8");
        }
        else if (path == "/chartGenerator.js")
        {
            ServeResource(stream, "chartGenerator.js", "application/javascript; charset=utf-8");
        }
        else if (path == "/app.js")
        {
            ServeResource(stream, "app.js", "application/javascript; charset=utf-8");
        }
        else if (path == "/icon.png")
        {
            ServeResource(stream, "icon.png", "image/png");
        }
        else if (path == "/favicon.ico")
        {
            ServeResource(stream, "app.ico", "image/x-icon");
        }
        else if (path == "/api/info")
        {
            clientConnected = true;
            JavaScriptSerializer ser = new JavaScriptSerializer();
            Dictionary<string, object> info = new Dictionary<string, object>();
            info["ok"] = true;
            info["hasYtDlp"] = !string.IsNullOrEmpty(ytDlpPath);
            info["cloneHeroSongs"] = cloneHeroSongsDir ?? "";
            SendJson(stream, 200, ser.Serialize(info));
        }
        else if (path == "/api/yt-audio")
        {
            string audioPath;
            lock (stateLock) { audioPath = lastYtAudioPath; }
            if (string.IsNullOrEmpty(audioPath) || !File.Exists(audioPath))
            {
                SendJson(stream, 404, "{\"ok\":false,\"error\":\"Áudio não encontrado.\"}");
                return;
            }
            byte[] data = File.ReadAllBytes(audioPath);
            SendBytes(stream, 200, "audio/mpeg", data);
        }
        else
        {
            SendBytes(stream, 404, "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Not Found"));
        }
    }

    static void HandlePost(NetworkStream stream, string path, byte[] body, string saveIdHeader)
    {
        if (path == "/api/ping")
        {
            clientConnected = true;
            SendJson(stream, 200, "{\"ok\":true}");
            return;
        }

        if (path == "/api/save-prepare")
        {
            HandleSavePrepare(stream, body);
            return;
        }

        if (path == "/api/save-audio")
        {
            HandleSaveAudio(stream, body, saveIdHeader);
            return;
        }

        if (path == "/api/save-folder")
        {
            HandleSaveFolder(stream, body);
            return;
        }

        if (path == "/api/yt-download")
        {
            HandleYtDownload(stream, body);
            return;
        }

        SendJson(stream, 404, "{\"ok\":false,\"error\":\"Endpoint não encontrado.\"}");
    }

    static string GetSaveRoot()
    {
        if (!string.IsNullOrEmpty(cloneHeroSongsDir) && Directory.Exists(cloneHeroSongsDir))
        {
            return cloneHeroSongsDir;
        }
        string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string downloads = Path.Combine(userProfile, "Downloads");
        if (Directory.Exists(downloads))
        {
            return Path.Combine(downloads, "CloneHeroCharts");
        }
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyMusic), "CloneHeroCharts");
    }

    static void HandleSavePrepare(NetworkStream stream, byte[] body)
    {
        JavaScriptSerializer ser = new JavaScriptSerializer();
        ser.MaxJsonLength = int.MaxValue;
        Dictionary<string, object> data;
        try
        {
            data = ser.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(body));
        }
        catch (Exception ex)
        {
            SendJson(stream, 400, ser.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "Dados inválidos: " + ex.Message } }));
            return;
        }

        string folderName = SanitizeName(GetString(data, "folderName", "Nova Musica"));
        string chartText = GetString(data, "chartText", "");
        string iniText = GetString(data, "iniText", "");
        string audioFilename = Path.GetFileName(GetString(data, "audioFilename", "song.mp3"));
        if (string.IsNullOrEmpty(audioFilename)) audioFilename = "song.mp3";

        try
        {
            string targetDir = Path.Combine(GetSaveRoot(), folderName);
            Directory.CreateDirectory(targetDir);

            UTF8Encoding utf8NoBom = new UTF8Encoding(false);
            File.WriteAllText(Path.Combine(targetDir, "notes.chart"), chartText, utf8NoBom);
            File.WriteAllText(Path.Combine(targetDir, "song.ini"), iniText, utf8NoBom);

            string id = Guid.NewGuid().ToString("N");
            lock (stateLock)
            {
                pendingSaves[id] = new string[] { targetDir, audioFilename };
            }

            Dictionary<string, object> resp = new Dictionary<string, object>();
            resp["ok"] = true;
            resp["id"] = id;
            resp["path"] = targetDir;
            SendJson(stream, 200, ser.Serialize(resp));
        }
        catch (Exception ex)
        {
            Dictionary<string, object> resp = new Dictionary<string, object>();
            resp["ok"] = false;
            resp["error"] = "Erro ao criar pasta: " + ex.Message;
            SendJson(stream, 500, ser.Serialize(resp));
        }
    }

    static void HandleSaveAudio(NetworkStream stream, byte[] body, string saveId)
    {
        JavaScriptSerializer ser = new JavaScriptSerializer();
        string[] entry = null;
        lock (stateLock)
        {
            if (!string.IsNullOrEmpty(saveId) && pendingSaves.ContainsKey(saveId))
            {
                entry = pendingSaves[saveId];
                pendingSaves.Remove(saveId);
            }
        }
        if (entry == null)
        {
            SendJson(stream, 400, "{\"ok\":false,\"error\":\"Sessão de salvamento inválida.\"}");
            return;
        }

        try
        {
            string targetDir = entry[0];
            string audioFilename = entry[1];
            string audioPath = Path.Combine(targetDir, audioFilename);
            File.WriteAllBytes(audioPath, body);

            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = "explorer.exe",
                    Arguments = "\"" + targetDir + "\"",
                    UseShellExecute = true
                });
            }
            catch { }

            Dictionary<string, object> resp = new Dictionary<string, object>();
            resp["ok"] = true;
            resp["path"] = targetDir;
            SendJson(stream, 200, ser.Serialize(resp));
        }
        catch (Exception ex)
        {
            Dictionary<string, object> resp = new Dictionary<string, object>();
            resp["ok"] = false;
            resp["error"] = "Erro ao gravar áudio: " + ex.Message;
            SendJson(stream, 500, ser.Serialize(resp));
        }
    }

    static void HandleSaveFolder(NetworkStream stream, byte[] body)
    {
        JavaScriptSerializer ser = new JavaScriptSerializer();
        ser.MaxJsonLength = int.MaxValue;
        Dictionary<string, object> data;
        try
        {
            string json = Encoding.UTF8.GetString(body);
            data = ser.Deserialize<Dictionary<string, object>>(json);
        }
        catch (Exception ex)
        {
            SendJson(stream, 400, ser.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "Dados inválidos: " + ex.Message } }));
            return;
        }

        string folderName = SanitizeName(GetString(data, "folderName", "Nova Musica"));
        string chartText = GetString(data, "chartText", "");
        string iniText = GetString(data, "iniText", "");
        string audioFilename = Path.GetFileName(GetString(data, "audioFilename", "song.mp3"));
        string audioBase64 = GetString(data, "audioBase64", "");

        if (string.IsNullOrEmpty(audioFilename)) audioFilename = "song.mp3";

        string chosenRoot = null;
        if (!string.IsNullOrEmpty(cloneHeroSongsDir) && Directory.Exists(cloneHeroSongsDir))
        {
            chosenRoot = cloneHeroSongsDir;
        }
        else
        {
            string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string downloads = Path.Combine(userProfile, "Downloads");
            if (Directory.Exists(downloads))
            {
                chosenRoot = Path.Combine(downloads, "CloneHeroCharts");
            }
            else
            {
                chosenRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyMusic), "CloneHeroCharts");
            }
        }

        try
        {
            string targetDir = Path.Combine(chosenRoot, folderName);
            Directory.CreateDirectory(targetDir);

            UTF8Encoding utf8NoBom = new UTF8Encoding(false);
            File.WriteAllText(Path.Combine(targetDir, "notes.chart"), chartText, utf8NoBom);
            File.WriteAllText(Path.Combine(targetDir, "song.ini"), iniText, utf8NoBom);

            if (!string.IsNullOrEmpty(audioBase64))
            {
                byte[] audioBytes = Convert.FromBase64String(audioBase64);
                File.WriteAllBytes(Path.Combine(targetDir, audioFilename), audioBytes);
            }

            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = "explorer.exe",
                    Arguments = "\"" + targetDir + "\"",
                    UseShellExecute = true
                });
            }
            catch { }

            Dictionary<string, object> resp = new Dictionary<string, object>();
            resp["ok"] = true;
            resp["path"] = targetDir;
            SendJson(stream, 200, ser.Serialize(resp));
        }
        catch (Exception ex)
        {
            Dictionary<string, object> resp = new Dictionary<string, object>();
            resp["ok"] = false;
            resp["error"] = "Erro ao gravar arquivos: " + ex.Message;
            SendJson(stream, 500, ser.Serialize(resp));
        }
    }

    static void HandleYtDownload(NetworkStream stream, byte[] body)
    {
        JavaScriptSerializer ser = new JavaScriptSerializer();
        if (string.IsNullOrEmpty(ytDlpPath))
        {
            SendJson(stream, 400, "{\"ok\":false,\"error\":\"yt-dlp não está instalado neste PC.\"}");
            return;
        }

        string url = "";
        try
        {
            Dictionary<string, object> data = ser.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(body));
            url = GetString(data, "url", "").Trim();
        }
        catch { }

        if (string.IsNullOrEmpty(url) || (!url.StartsWith("http://") && !url.StartsWith("https://")))
        {
            SendJson(stream, 400, "{\"ok\":false,\"error\":\"URL inválida.\"}");
            return;
        }

        busyDialog = true;
        try
        {
            CleanupTempAudio();
            string tempDir = Path.Combine(Path.GetTempPath(), "CloneHeroCharterYT_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(tempDir);
            string outTemplate = Path.Combine(tempDir, "%(title)s.%(ext)s");

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = ytDlpPath;
            psi.Arguments = "-x --audio-format mp3 --no-playlist -o \"" + outTemplate + "\" \"" + url.Replace("\"", "") + "\"";
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardError = true;
            psi.RedirectStandardOutput = true;

            using (Process p = Process.Start(psi))
            {
                string stdErr = p.StandardError.ReadToEnd();
                p.WaitForExit(180000);
                if (p.ExitCode != 0)
                {
                    Dictionary<string, object> errResp = new Dictionary<string, object>();
                    errResp["ok"] = false;
                    errResp["error"] = "yt-dlp falhou: " + (string.IsNullOrEmpty(stdErr) ? ("código " + p.ExitCode) : stdErr.Trim());
                    SendJson(stream, 500, ser.Serialize(errResp));
                    return;
                }
            }

            string[] mp3s = Directory.GetFiles(tempDir, "*.mp3");
            if (mp3s.Length == 0)
            {
                SendJson(stream, 500, "{\"ok\":false,\"error\":\"Nenhum arquivo MP3 foi gerado. Verifique se o ffmpeg está instalado.\"}");
                return;
            }

            string filePath = mp3s[0];
            lock (stateLock) { lastYtAudioPath = filePath; }

            Dictionary<string, object> resp = new Dictionary<string, object>();
            resp["ok"] = true;
            resp["title"] = Path.GetFileNameWithoutExtension(filePath);
            SendJson(stream, 200, ser.Serialize(resp));
        }
        catch (Exception ex)
        {
            Dictionary<string, object> resp = new Dictionary<string, object>();
            resp["ok"] = false;
            resp["error"] = "Erro ao executar yt-dlp: " + ex.Message;
            SendJson(stream, 500, ser.Serialize(resp));
        }
        finally
        {
            busyDialog = false;
            Interlocked.Exchange(ref lastPingTicks, DateTime.UtcNow.Ticks);
        }
    }

    static void ServeResource(NetworkStream stream, string resourceName, string contentType)
    {
        Assembly asm = Assembly.GetExecutingAssembly();
        using (Stream rs = asm.GetManifestResourceStream(resourceName))
        {
            if (rs == null)
            {
                SendBytes(stream, 404, "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Missing embedded resource: " + resourceName));
                return;
            }
            using (MemoryStream ms = new MemoryStream())
            {
                rs.CopyTo(ms);
                SendBytes(stream, 200, contentType, ms.ToArray());
            }
        }
    }

    static void SendJson(NetworkStream stream, int statusCode, string json)
    {
        SendBytes(stream, statusCode, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json));
    }

    static void SendBytes(NetworkStream stream, int statusCode, string contentType, byte[] data)
    {
        string reason = "OK";
        if (statusCode == 204) reason = "No Content";
        else if (statusCode == 400) reason = "Bad Request";
        else if (statusCode == 404) reason = "Not Found";
        else if (statusCode == 405) reason = "Method Not Allowed";
        else if (statusCode == 413) reason = "Payload Too Large";
        else if (statusCode == 500) reason = "Internal Server Error";

        string headers =
            "HTTP/1.1 " + statusCode + " " + reason + "\r\n" +
            "Content-Type: " + contentType + "\r\n" +
            "Content-Length: " + data.Length + "\r\n" +
            "Cache-Control: no-store\r\n" +
            "Connection: close\r\n\r\n";

        byte[] headerBytes = Encoding.ASCII.GetBytes(headers);
        stream.Write(headerBytes, 0, headerBytes.Length);
        if (data.Length > 0)
        {
            stream.Write(data, 0, data.Length);
        }
        stream.Flush();
    }

    static string GetString(Dictionary<string, object> dict, string key, string fallback)
    {
        if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return fallback;
        return dict[key].ToString();
    }

    static string SanitizeName(string name)
    {
        if (string.IsNullOrWhiteSpace(name)) return "Nova Musica";
        char[] invalid = Path.GetInvalidFileNameChars();
        StringBuilder sb = new StringBuilder();
        foreach (char c in name.Trim())
        {
            bool bad = false;
            for (int i = 0; i < invalid.Length; i++)
            {
                if (c == invalid[i]) { bad = true; break; }
            }
            sb.Append(bad ? '_' : c);
        }
        string clean = sb.ToString().Trim().TrimEnd('.');
        return string.IsNullOrEmpty(clean) ? "Nova Musica" : clean;
    }

    static string FindYtDlp()
    {
        string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
        string[] dirs = pathEnv.Split(';');
        foreach (string d in dirs)
        {
            try
            {
                string trimmed = d.Trim();
                if (string.IsNullOrEmpty(trimmed)) continue;
                string cand = Path.Combine(trimmed, "yt-dlp.exe");
                if (File.Exists(cand)) return cand;
            }
            catch { }
        }
        try
        {
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string wingetLinks = Path.Combine(local, @"Microsoft\WinGet\Links\yt-dlp.exe");
            if (File.Exists(wingetLinks)) return wingetLinks;
        }
        catch { }
        return null;
    }

    static string FindCloneHeroSongs()
    {
        try
        {
            string docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
            string[] candidates = new string[]
            {
                Path.Combine(docs, @"Clone Hero\Songs"),
                @"C:\Clone Hero\Songs"
            };
            foreach (string c in candidates)
            {
                if (Directory.Exists(c)) return c;
            }
        }
        catch { }
        return null;
    }

    static void CleanupTempAudio()
    {
        try
        {
            string p;
            lock (stateLock)
            {
                p = lastYtAudioPath;
                lastYtAudioPath = null;
            }
            if (!string.IsNullOrEmpty(p))
            {
                string dir = Path.GetDirectoryName(p);
                if (!string.IsNullOrEmpty(dir) && dir.Contains("CloneHeroCharterYT_") && Directory.Exists(dir))
                {
                    Directory.Delete(dir, true);
                }
            }
        }
        catch { }
    }
}
