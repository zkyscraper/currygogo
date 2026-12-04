using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace YaoyangAgent
{
    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            try
            {
                Console.OutputEncoding = Encoding.UTF8;
            }
            catch
            {
            }

            Console.Title = "曜阳远控 · 主机端";

            Config config = Config.LoadOrCreate(args);
            Agent agent = new Agent(config);

            Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e)
            {
                e.Cancel = true;
                agent.RequestQuit();
            };

            Thread commandThread = new Thread(agent.CommandLoop);
            commandThread.IsBackground = true;
            commandThread.Name = "console-commands";
            commandThread.Start();

            agent.RunAsync().GetAwaiter().GetResult();
        }
    }

    internal sealed class Config
    {
        public string ServerUrl = "";
        public string DeviceId = "";
        public string Password = "";
        public string Token = "";
        public string Name = "";

        public static string ConfigDir
        {
            get
            {
                string dir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                    "YaoyangRemote"
                );
                Directory.CreateDirectory(dir);
                return dir;
            }
        }

        public static string ConfigPath
        {
            get { return Path.Combine(ConfigDir, "agent-config.json"); }
        }

        public static string LogPath
        {
            get { return Path.Combine(ConfigDir, "agent.log"); }
        }

        public static Config LoadOrCreate(string[] args)
        {
            Config config = null;
            JavaScriptSerializer json = new JavaScriptSerializer();

            try
            {
                if (File.Exists(ConfigPath))
                {
                    string raw = File.ReadAllText(ConfigPath, Encoding.UTF8);
                    config = json.Deserialize<Config>(raw);
                }
            }
            catch (Exception ex)
            {
                Log.Write("读取配置失败：" + ex.Message);
            }

            if (config == null) config = new Config();

            string serverArg = GetArg(args, "--server");
            string nameArg = GetArg(args, "--name");

            if (!string.IsNullOrEmpty(serverArg)) config.ServerUrl = serverArg.Trim();
            if (!string.IsNullOrEmpty(nameArg)) config.Name = nameArg.Trim();

            if (string.IsNullOrEmpty(config.ServerUrl))
            {
                config.ServerUrl = ServerDefaults.ServerUrl;
            }
            if (string.IsNullOrEmpty(config.DeviceId) || !IsValidDeviceId(config.DeviceId))
            {
                config.DeviceId = Generator.DeviceId();
            }
            if (string.IsNullOrEmpty(config.Password))
            {
                config.Password = Generator.Password();
            }
            if (string.IsNullOrEmpty(config.Name))
            {
                config.Name = SafeMachineName();
            }

            config.Save();
            return config;
        }

        public static string SafeMachineName()
        {
            try
            {
                string name = Environment.MachineName;
                if (string.IsNullOrEmpty(name)) return "Windows 设备";
                return name.Length > 32 ? name.Substring(0, 32) : name;
            }
            catch
            {
                return "Windows 设备";
            }
        }

        public static bool IsValidDeviceId(string id)
        {
            return !string.IsNullOrEmpty(id) && System.Text.RegularExpressions.Regex.IsMatch(id, "^[0-9]{9}$");
        }

        private static string GetArg(string[] args, string name)
        {
            if (args == null) return null;
            for (int i = 0; i < args.Length; i++)
            {
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 < args.Length) return args[i + 1];
                }
                if (args[i].StartsWith(name + "=", StringComparison.OrdinalIgnoreCase))
                {
                    return args[i].Substring(name.Length + 1);
                }
            }
            return null;
        }

        public void Save()
        {
            try
            {
                JavaScriptSerializer json = new JavaScriptSerializer();
                string raw = json.Serialize(this);
                string tmp = ConfigPath + ".tmp";
                File.WriteAllText(tmp, raw, new UTF8Encoding(false));
                if (File.Exists(ConfigPath)) File.Delete(ConfigPath);
                File.Move(tmp, ConfigPath);
            }
            catch (Exception ex)
            {
                Log.Write("保存配置失败：" + ex.Message);
            }
        }

        public void RegenerateIdentity()
        {
            DeviceId = Generator.DeviceId();
            Password = Generator.Password();
            Token = "";
            Save();
        }
    }

    internal static class Generator
    {
        private const string Alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        private static readonly RNGCryptoServiceProvider Rng = new RNGCryptoServiceProvider();

        public static int Next(int max)
        {
            byte[] bytes = new byte[4];
            Rng.GetBytes(bytes);
            int value = BitConverter.ToInt32(bytes, 0) & 0x7fffffff;
            return value % max;
        }

        public static string DeviceId()
        {
            StringBuilder sb = new StringBuilder(9);
            sb.Append((char)('1' + Next(9)));
            for (int i = 1; i < 9; i++) sb.Append((char)('0' + Next(10)));
            return sb.ToString();
        }

        public static string Password()
        {
            StringBuilder sb = new StringBuilder(6);
            for (int i = 0; i < 6; i++) sb.Append(Alphabet[Next(Alphabet.Length)]);
            return sb.ToString();
        }

        public static int TransferId()
        {
            byte[] bytes = new byte[4];
            Rng.GetBytes(bytes);
            int id = BitConverter.ToInt32(bytes, 0) & 0x3fffffff;
            if (id == 0) id = 1;
            return id;
        }
    }

    internal static class Log
    {
        private static readonly object Sync = new object();
        private static readonly string PathFile = Config.LogPath;

        public static void Write(string message)
        {
            string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + message;
            Console.WriteLine(line);
            try
            {
                lock (Sync)
                {
                    File.AppendAllText(PathFile, line + Environment.NewLine, new UTF8Encoding(false));
                    FileInfo info = new FileInfo(PathFile);
                    if (info.Length > 2 * 1024 * 1024)
                    {
                        string old = PathFile + ".1";
                        if (File.Exists(old)) File.Delete(old);
                        File.Move(PathFile, old);
                    }
                }
            }
            catch
            {
            }
        }

        public static void Error(string message, Exception ex)
        {
            Write(message + (ex == null ? "" : "：" + ex.Message));
        }
    }

    internal sealed class WsMessage
    {
        public bool Binary;
        public byte[] Data;
        public string Text
        {
            get { return Data == null ? "" : Encoding.UTF8.GetString(Data); }
        }
    }

    internal sealed class Agent
    {
        private readonly Config _config;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();
        private readonly SemaphoreSlim _sendLock = new SemaphoreSlim(1, 1);
        private readonly ClipboardSync _clipboard;
        private readonly FileService _files;

        private ClientWebSocket _ws;
        private CancellationTokenSource _connCts;
        private volatile bool _quit;
        private volatile bool _viewerActive;
        private volatile int _fps = 20;
        private volatile int _quality = 72;
        private volatile int _scalePercent = 100;
        private volatile int _monitorIndex;
        private int _forceKeyframe = 1;
        private int _seq;
        private readonly Stopwatch _clock = Stopwatch.StartNew();

        private Bitmap _captureBitmap;
        private int _captureMonitor = -1;
        private int _captureWidth;
        private int _captureHeight;
        private Bitmap _scaledBitmap;
        private int _scaledWidth;
        private int _scaledHeight;
        private ImageCodecInfo _jpegCodec;

        private int _sendInFlight;
        private int _statFrames;
        private long _statBytes;
        private long _statStart = Environment.TickCount;
        private double _captureMs;
        private double _encodeMs;
        private int _lastFrameWidth;
        private int _lastFrameHeight;

        public Agent(Config config)
        {
            _config = config;
            _clipboard = new ClipboardSync(OnLocalClipboard);
            _files = new FileService(SendJsonSafe);
            _files.AttachSender(delegate(byte[] data, CancellationToken token)
            {
                return SendBytesAsync(data, token);
            });
        }

        public void RequestQuit()
        {
            _quit = true;
            Log.Write("正在退出…");
            CancellationTokenSource cts = _connCts;
            if (cts != null)
            {
                try
                {
                    cts.Cancel();
                }
                catch
                {
                }
            }
            ClientWebSocket ws = _ws;
            if (ws != null && ws.State == WebSocketState.Open)
            {
                try
                {
                    ws.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "quit", CancellationToken.None)
                        .Wait(1000);
                }
                catch
                {
                }
            }
        }

        public async Task RunAsync()
        {
            PrintBanner();
            _clipboard.Start();
            _files.EnsureRoot();

            int attempt = 0;
            while (!_quit)
            {
                try
                {
                    bool fatal = await ConnectOnceAsync();
                    attempt = 0;
                    if (fatal)
                    {
                        Log.Write("认证未通过，正在生成新的设备身份并重试…");
                        _config.RegenerateIdentity();
                        PrintIdentity();
                        await Task.Delay(1500);
                    }
                }
                catch (Exception ex)
                {
                    if (!_quit)
                    {
                        Log.Write("连接中断：" + Describe(ex));
                    }
                }

                _viewerActive = false;
                _clipboard.Enabled = false;
                CloseSocket();

                if (_quit) break;
                attempt++;
                int wait = attempt <= 1 ? 1 : attempt == 2 ? 3 : attempt == 3 ? 6 : 12;
                Log.Write("将在 " + wait + " 秒后重连…");
                await Task.Delay(wait * 1000);
            }

            _clipboard.Stop();
            Log.Write("主机端已停止");
        }

        private async Task<bool> ConnectOnceAsync()
        {
            _connCts = new CancellationTokenSource();
            CancellationToken token = _connCts.Token;
            _ws = new ClientWebSocket();
            _ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(20);

            Log.Write("正在连接服务器 " + _config.ServerUrl + " …");
            await _ws.ConnectAsync(new Uri(_config.ServerUrl), token);

            Dictionary<string, object> hello = new Dictionary<string, object>();
            hello["type"] = "hello";
            hello["deviceId"] = _config.DeviceId;
            hello["password"] = _config.Password;
            hello["token"] = _config.Token;
            hello["name"] = _config.Name;
            hello["os"] = Environment.OSVersion.VersionString;
            hello["version"] = "1.0.0";
            hello["machine"] = Environment.MachineName;
            await SendJsonAsync(hello, token);

            WsMessage reply;
            using (CancellationTokenSource timeout = new CancellationTokenSource(12000))
            using (CancellationTokenSource linked = CancellationTokenSource.CreateLinkedTokenSource(token, timeout.Token))
            {
                reply = await ReceiveMessageAsync(linked.Token);
            }

            if (reply == null || reply.Binary)
            {
                throw new Exception("服务器没有返回有效的握手响应");
            }

            Dictionary<string, object> msg = ParseObject(reply.Text);
            string type = GetString(msg, "type");
            if (type == "hello-error")
            {
                string code = GetString(msg, "code");
                string message = GetString(msg, "message");
                Log.Write("服务器拒绝连接：" + message + " (" + code + ")");
                return code == "auth-failed" || code == "bad-device" || code == "bad-password";
            }
            if (type != "hello-ok")
            {
                throw new Exception("握手响应异常：" + type);
            }

            string newToken = GetString(msg, "token");
            if (!string.IsNullOrEmpty(newToken))
            {
                _config.Token = newToken;
                _config.Save();
            }
            string serverName = GetString(msg, "name");
            if (!string.IsNullOrEmpty(serverName) && serverName != _config.Name)
            {
                _config.Name = serverName;
                _config.Save();
            }

            Log.Write("已连接到服务器，等待远程协助…");
            PrintStatusLine();

            Task receive = ReceiveLoopAsync(token);
            Task capture = CaptureLoopAsync(token);
            Task clipboard = Task.FromResult(0);

            await receive;

            try
            {
                _connCts.Cancel();
            }
            catch
            {
            }
            try
            {
                await Task.WhenAny(Task.WhenAll(capture, clipboard), Task.Delay(2000));
            }
            catch
            {
            }
            return false;
        }

        private async Task ReceiveLoopAsync(CancellationToken token)
        {
            try
            {
                while (!token.IsCancellationRequested && _ws != null && _ws.State == WebSocketState.Open)
                {
                    WsMessage message = await ReceiveMessageAsync(token);
                    if (message == null) break;
                    if (message.Binary)
                    {
                        _files.HandleChunk(message.Data);
                        continue;
                    }
                    HandleServerMessage(message.Text);
                }
            }
            catch (OperationCanceledException)
            {
            }
            catch (Exception ex)
            {
                if (!_quit) Log.Write("接收线程结束：" + Describe(ex));
            }
            finally
            {
                _viewerActive = false;
            }
        }

        private void HandleServerMessage(string text)
        {
            Dictionary<string, object> msg;
            try
            {
                msg = ParseObject(text);
            }
            catch
            {
                return;
            }

            string type = GetString(msg, "type");
            switch (type)
            {
                case "viewer-joined":
                    _viewerActive = true;
                    _forceKeyframe = 1;
                    _clipboard.Enabled = true;
                    _clipboard.RequestSnapshot();
                    _statFrames = 0;
                    _statBytes = 0;
                    _statStart = Environment.TickCount;
                    Log.Write("远程会话已建立，开始传输画面");
                    SendMonitors();
                    break;

                case "viewer-left":
                    _viewerActive = false;
                    _clipboard.Enabled = false;
                    _files.AbortTransfers();
                    Log.Write("远程会话已结束");
                    break;

                case "input":
                    HandleInput(msg);
                    break;

                case "key":
                    InputInjector.Key(GetInt(msg, "vk", 0), GetBool(msg, "down"), GetBool(msg, "ext"));
                    break;

                case "text":
                    InputInjector.Text(GetString(msg, "text"));
                    break;

                case "clipboard":
                    _clipboard.SetRemoteText(GetString(msg, "text"));
                    break;

                case "quality":
                    _fps = Math.Max(1, Math.Min(30, GetInt(msg, "fps", 20)));
                    _quality = Math.Max(15, Math.Min(95, GetInt(msg, "quality", 72)));
                    int scale = (int)Math.Round(GetDouble(msg, "scale", 1.0) * 100);
                    _scalePercent = Math.Max(25, Math.Min(100, scale));
                    _forceKeyframe = 1;
                    break;

                case "monitor":
                    int index = GetInt(msg, "index", 0);
                    if (index != _monitorIndex)
                    {
                        _monitorIndex = Math.Max(0, Math.Min(15, index));
                        _forceKeyframe = 1;
                        _captureMonitor = -1;
                    }
                    break;

                case "keyframe":
                    _forceKeyframe = 1;
                    break;

                case "ping":
                    Dictionary<string, object> pong = new Dictionary<string, object>();
                    pong["type"] = "pong";
                    pong["t"] = msg.ContainsKey("t") ? msg["t"] : 0;
                    SendJsonSafe(pong);
                    break;

                case "file-start":
                    _files.BeginUpload(
                        GetInt(msg, "id", 0),
                        GetString(msg, "name"),
                        GetLong(msg, "size", 0)
                    );
                    break;

                case "file-end":
                    _files.FinishUpload(GetInt(msg, "id", 0));
                    break;

                case "file-cancel":
                    _files.CancelUpload(GetInt(msg, "id", 0));
                    break;

                case "file-list":
                    _files.List(GetString(msg, "requestId"), GetString(msg, "path"));
                    break;

                case "file-download":
                    CancellationToken downloadToken = _connCts == null ? CancellationToken.None : _connCts.Token;
                    string downloadPath = GetString(msg, "path");
                    Task downloadTask = Task.Run(delegate { return _files.SendFile(downloadPath, downloadToken); });
                    downloadTask.ContinueWith(delegate(Task t)
                    {
                        if (t.IsFaulted) Log.Write("文件下载任务失败：" + Describe(t.Exception));
                    });
                    break;

                case "fs-open":
                    _files.OpenFolder();
                    break;

                case "notice":
                    Log.Write("服务器提示：" + GetString(msg, "message"));
                    break;
            }
        }

        private void HandleInput(Dictionary<string, object> msg)
        {
            string action = GetString(msg, "a");
            int x = GetInt(msg, "x", 0);
            int y = GetInt(msg, "y", 0);
            int button = GetInt(msg, "b", 0);
            int delta = GetInt(msg, "d", 0);

            if (action == "m")
            {
                InputInjector.MouseMove(x, y, _monitorIndex, _scalePercent / 100.0);
            }
            else if (action == "d" || action == "u")
            {
                InputInjector.MouseButton(button, action == "d");
            }
            else if (action == "w")
            {
                InputInjector.Wheel(delta);
            }
        }

        private async Task CaptureLoopAsync(CancellationToken token)
        {
            try
            {
                while (!token.IsCancellationRequested && !_quit)
                {
                    if (!_viewerActive)
                    {
                        await Task.Delay(80, token);
                        continue;
                    }
                    if (Volatile.Read(ref _sendInFlight) > 2)
                    {
                        await Task.Delay(12, token);
                        continue;
                    }

                    int started = Environment.TickCount;
                    int fps = _fps;
                    int quality = _quality;
                    int scalePercent = _scalePercent;
                    int monitorIndex = _monitorIndex;
                    int force = Interlocked.Exchange(ref _forceKeyframe, 0);

                    bool captureFailed = false;
                    try
                    {
                        CaptureAndSend(fps, quality, scalePercent, monitorIndex, force != 0);
                    }
                    catch (Exception ex)
                    {
                        Log.Write("画面采集失败：" + Describe(ex));
                        captureFailed = true;
                    }

                    if (captureFailed) await Task.Delay(500, token);
                    if (_viewerActive) SendStatsIfDue();

                    int elapsed = Environment.TickCount - started;
                    int interval = 1000 / Math.Max(1, fps);
                    int delay = interval - elapsed;
                    if (delay < 5) delay = 5;
                    await Task.Delay(delay, token);
                }
            }
            catch (OperationCanceledException)
            {
            }
            catch (Exception ex)
            {
                if (!_quit) Log.Write("采集线程结束：" + Describe(ex));
            }
        }

        private void CaptureAndSend(int fps, int quality, int scalePercent, int monitorIndex, bool force)
        {
            Screen[] screens = Screen.AllScreens;
            if (monitorIndex < 0 || monitorIndex >= screens.Length) monitorIndex = 0;
            if (screens.Length == 0) throw new Exception("没有可用的显示器");
            Screen screen = screens[monitorIndex];
            Rectangle bounds = screen.Bounds;
            if (bounds.Width <= 0 || bounds.Height <= 0) throw new Exception("显示器尺寸无效");

            if (_captureBitmap == null || _captureMonitor != monitorIndex ||
                _captureWidth != bounds.Width || _captureHeight != bounds.Height)
            {
                if (_captureBitmap != null) _captureBitmap.Dispose();
                _captureBitmap = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb);
                _captureMonitor = monitorIndex;
                _captureWidth = bounds.Width;
                _captureHeight = bounds.Height;
                force = true;
            }

            long captureStart = Stopwatch.GetTimestamp();
            using (Graphics graphics = Graphics.FromImage(_captureBitmap))
            {
                graphics.CopyFromScreen(
                    bounds.X,
                    bounds.Y,
                    0,
                    0,
                    new Size(bounds.Width, bounds.Height),
                    CopyPixelOperation.SourceCopy
                );
            }
            double captureMs = (Stopwatch.GetTimestamp() - captureStart) * 1000.0 / Stopwatch.Frequency;
            _captureMs = _captureMs <= 0 ? captureMs : _captureMs * 0.8 + captureMs * 0.2;

            long now = _clock.ElapsedMilliseconds;
            long hash = FastHash(_captureBitmap);
            bool changed = hash != _lastHash;
            bool stale = now - _lastSentAt >= 1500;
            if (!force && !changed && !stale)
            {
                return;
            }

            Bitmap source = _captureBitmap;
            int targetWidth = bounds.Width;
            int targetHeight = bounds.Height;
            if (scalePercent < 100)
            {
                targetWidth = Math.Max(2, (int)Math.Round(bounds.Width * scalePercent / 100.0));
                targetHeight = Math.Max(2, (int)Math.Round(bounds.Height * scalePercent / 100.0));
                if (_scaledBitmap == null || _scaledWidth != targetWidth || _scaledHeight != targetHeight)
                {
                    if (_scaledBitmap != null) _scaledBitmap.Dispose();
                    _scaledBitmap = new Bitmap(targetWidth, targetHeight, PixelFormat.Format24bppRgb);
                    _scaledWidth = targetWidth;
                    _scaledHeight = targetHeight;
                }
                using (Graphics graphics = Graphics.FromImage(_scaledBitmap))
                {
                    graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
                    graphics.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighSpeed;
                    graphics.CompositingQuality = System.Drawing.Drawing2D.CompositingQuality.HighSpeed;
                    graphics.DrawImage(source, 0, 0, targetWidth, targetHeight);
                }
                source = _scaledBitmap;
            }

            long encodeStart = Stopwatch.GetTimestamp();
            byte[] jpeg = EncodeJpeg(source, quality);
            double encodeMs = (Stopwatch.GetTimestamp() - encodeStart) * 1000.0 / Stopwatch.Frequency;
            _encodeMs = _encodeMs <= 0 ? encodeMs : _encodeMs * 0.8 + encodeMs * 0.2;

            _lastHash = hash;
            _lastSentAt = now;
            _lastFrameWidth = targetWidth;
            _lastFrameHeight = targetHeight;
            int seq = Interlocked.Increment(ref _seq);

            byte[] frame = BuildFrame(jpeg, monitorIndex, targetWidth, targetHeight, seq, (int)now);
            if (SendBytesSafe(frame))
            {
                _statFrames++;
                _statBytes += frame.Length;
            }
        }

        private long _lastHash;
        private long _lastSentAt;

        private byte[] BuildFrame(byte[] jpeg, int monitor, int width, int height, int seq, int elapsed)
        {
            byte[] frame = new byte[20 + jpeg.Length];
            frame[0] = 0x53;
            frame[1] = 0x52;
            frame[2] = 1;
            frame[3] = (byte)monitor;
            WriteU16(frame, 4, width);
            WriteU16(frame, 6, height);
            WriteU32(frame, 8, (uint)seq);
            WriteU32(frame, 12, (uint)elapsed);
            WriteU32(frame, 16, (uint)jpeg.Length);
            Buffer.BlockCopy(jpeg, 0, frame, 20, jpeg.Length);
            return frame;
        }

        private byte[] EncodeJpeg(Bitmap bitmap, int quality)
        {
            if (_jpegCodec == null)
            {
                foreach (ImageCodecInfo codec in ImageCodecInfo.GetImageEncoders())
                {
                    if (codec.MimeType == "image/jpeg")
                    {
                        _jpegCodec = codec;
                        break;
                    }
                }
            }
            if (_jpegCodec == null) throw new Exception("系统缺少 JPEG 编码器");

            using (EncoderParameters parameters = new EncoderParameters(1))
            using (EncoderParameter parameter = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality))
            using (MemoryStream stream = new MemoryStream(256 * 1024))
            {
                parameters.Param[0] = parameter;
                bitmap.Save(stream, _jpegCodec, parameters);
                return stream.ToArray();
            }
        }

        private unsafe long FastHash(Bitmap bitmap)
        {
            BitmapData data = bitmap.LockBits(
                new Rectangle(0, 0, bitmap.Width, bitmap.Height),
                ImageLockMode.ReadOnly,
                PixelFormat.Format24bppRgb
            );
            try
            {
                ulong hash = 1469598103934665603UL;
                byte* pointer = (byte*)data.Scan0;
                int bytes = Math.Abs(data.Stride) * bitmap.Height;
                for (int i = 0; i < bytes; i += 2)
                {
                    hash ^= pointer[i];
                    hash *= 1099511628211UL;
                }
                hash ^= (ulong)bitmap.Width;
                hash *= 1099511628211UL;
                hash ^= (ulong)bitmap.Height;
                return (long)hash;
            }
            finally
            {
                bitmap.UnlockBits(data);
            }
        }

        private void SendStatsIfDue()
        {
            int elapsed = (int)(Environment.TickCount - _statStart);
            if (elapsed < 2000) return;

            double seconds = elapsed / 1000.0;
            Dictionary<string, object> stats = new Dictionary<string, object>();
            stats["type"] = "stats";
            stats["fps"] = Math.Round(_statFrames / seconds, 1);
            stats["kbps"] = Math.Round(_statBytes * 8.0 / seconds / 1000.0, 1);
            stats["captureMs"] = Math.Round(_captureMs, 2);
            stats["encodeMs"] = Math.Round(_encodeMs, 2);
            stats["width"] = _lastFrameWidth;
            stats["height"] = _lastFrameHeight;
            stats["monitor"] = _monitorIndex;
            stats["quality"] = _quality;
            stats["scale"] = _scalePercent;
            SendJsonSafe(stats);

            _statFrames = 0;
            _statBytes = 0;
            _statStart = Environment.TickCount;
        }

        private void SendMonitors()
        {
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            Screen[] screens = Screen.AllScreens;
            for (int i = 0; i < screens.Length; i++)
            {
                Screen screen = screens[i];
                Dictionary<string, object> item = new Dictionary<string, object>();
                item["index"] = i;
                item["name"] = screen.DeviceName;
                item["width"] = screen.Bounds.Width;
                item["height"] = screen.Bounds.Height;
                item["x"] = screen.Bounds.X;
                item["y"] = screen.Bounds.Y;
                item["primary"] = screen.Primary;
                list.Add(item);
            }
            Dictionary<string, object> message = new Dictionary<string, object>();
            message["type"] = "monitors";
            message["monitors"] = list;
            message["active"] = _monitorIndex;
            SendJsonSafe(message);
        }

        private void OnLocalClipboard(string text)
        {
            if (!_viewerActive || string.IsNullOrEmpty(text)) return;
            Dictionary<string, object> message = new Dictionary<string, object>();
            message["type"] = "clipboard";
            message["text"] = text;
            SendJsonSafe(message);
        }

        private void SendJsonSafe(Dictionary<string, object> message)
        {
            try
            {
                string json = _json.Serialize(message);
                Task task = SendTextAsync(json, _connCts == null ? CancellationToken.None : _connCts.Token);
                task.ContinueWith(delegate(Task t)
                {
                    if (t.IsFaulted && !_quit) Log.Write("发送消息失败：" + Describe(t.Exception));
                });
            }
            catch (Exception ex)
            {
                if (!_quit) Log.Write("序列化消息失败：" + ex.Message);
            }
        }

        private bool SendBytesSafe(byte[] data)
        {
            try
            {
                Interlocked.Increment(ref _sendInFlight);
                Task task = SendBytesAsync(data, _connCts == null ? CancellationToken.None : _connCts.Token);
                task.ContinueWith(delegate(Task t)
                {
                    Interlocked.Decrement(ref _sendInFlight);
                    if (t.IsFaulted && !_quit) Log.Write("发送画面失败：" + Describe(t.Exception));
                });
                return true;
            }
            catch
            {
                Interlocked.Decrement(ref _sendInFlight);
                return false;
            }
        }

        private async Task SendTextAsync(string text, CancellationToken token)
        {
            byte[] data = Encoding.UTF8.GetBytes(text);
            await SendLockedAsync(data, WebSocketMessageType.Text, token);
        }

        private async Task SendJsonAsync(Dictionary<string, object> message, CancellationToken token)
        {
            string json = _json.Serialize(message);
            byte[] data = Encoding.UTF8.GetBytes(json);
            await SendLockedAsync(data, WebSocketMessageType.Text, token);
        }

        private async Task SendBytesAsync(byte[] data, CancellationToken token)
        {
            await SendLockedAsync(data, WebSocketMessageType.Binary, token);
        }

        private async Task SendLockedAsync(byte[] data, WebSocketMessageType type, CancellationToken token)
        {
            await _sendLock.WaitAsync(token);
            try
            {
                ClientWebSocket ws = _ws;
                if (ws == null || ws.State != WebSocketState.Open)
                {
                    throw new WebSocketException("WebSocket 未连接");
                }
                await ws.SendAsync(new ArraySegment<byte>(data), type, true, token);
            }
            finally
            {
                _sendLock.Release();
            }
        }

        private async Task<WsMessage> ReceiveMessageAsync(CancellationToken token)
        {
            byte[] buffer = new byte[16 * 1024];
            using (MemoryStream stream = new MemoryStream())
            {
                WebSocketMessageType messageType = WebSocketMessageType.Text;
                while (true)
                {
                    WebSocketReceiveResult result = await _ws.ReceiveAsync(new ArraySegment<byte>(buffer), token);
                    if (result.MessageType == WebSocketMessageType.Close)
                    {
                        return null;
                    }
                    messageType = result.MessageType;
                    stream.Write(buffer, 0, result.Count);
                    if (stream.Length > 1024 * 1024)
                    {
                        throw new Exception("收到超大消息");
                    }
                    if (result.EndOfMessage) break;
                }
                WsMessage message = new WsMessage();
                message.Binary = messageType == WebSocketMessageType.Binary;
                message.Data = stream.ToArray();
                return message;
            }
        }

        private void CloseSocket()
        {
            ClientWebSocket ws = _ws;
            _ws = null;
            if (ws != null)
            {
                try
                {
                    if (ws.State == WebSocketState.Open || ws.State == WebSocketState.CloseReceived)
                    {
                        ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", CancellationToken.None)
                            .Wait(800);
                    }
                }
                catch
                {
                }
                try
                {
                    ws.Dispose();
                }
                catch
                {
                }
            }
            if (_connCts != null)
            {
                try
                {
                    _connCts.Dispose();
                }
                catch
                {
                }
                _connCts = null;
            }
        }

        public void CommandLoop()
        {
            while (!_quit)
            {
                Console.Write("› ");
                string line;
                try
                {
                    line = Console.ReadLine();
                }
                catch
                {
                    break;
                }
                if (line == null) break;
                HandleCommand(line.Trim());
            }
        }

        private void HandleCommand(string line)
        {
            if (string.IsNullOrEmpty(line)) return;
            string command = line;
            string argument = "";
            int space = line.IndexOf(' ');
            if (space > 0)
            {
                command = line.Substring(0, space).Trim();
                argument = line.Substring(space + 1).Trim();
            }
            command = command.ToLowerInvariant();

            if (command == "help" || command == "帮助" || command == "?")
            {
                Console.WriteLine("  pass          重置访问密码");
                Console.WriteLine("  name <名称>   修改设备名称");
                Console.WriteLine("  id            显示设备号与密码");
                Console.WriteLine("  folder        打开共享文件夹");
                Console.WriteLine("  status        显示连接状态");
                Console.WriteLine("  quit          退出主机端");
                return;
            }

            if (command == "id" || command == "设备号")
            {
                PrintIdentity();
                return;
            }

            if (command == "pass" || command == "密码")
            {
                _config.Password = Generator.Password();
                _config.Save();
                Dictionary<string, object> profile = new Dictionary<string, object>();
                profile["type"] = "profile";
                profile["password"] = _config.Password;
                SendJsonSafe(profile);
                Console.WriteLine("  新的访问密码：" + _config.Password + "（已同步到服务器）");
                return;
            }

            if (command == "name" || command == "名称")
            {
                if (string.IsNullOrEmpty(argument))
                {
                    Console.WriteLine("  用法：name 办公室电脑");
                    return;
                }
                _config.Name = argument.Length > 40 ? argument.Substring(0, 40) : argument;
                _config.Save();
                Dictionary<string, object> profile = new Dictionary<string, object>();
                profile["type"] = "profile";
                profile["name"] = _config.Name;
                SendJsonSafe(profile);
                Console.WriteLine("  设备名称已更新：" + _config.Name);
                return;
            }

            if (command == "folder" || command == "目录")
            {
                _files.OpenFolder();
                Console.WriteLine("  已打开共享文件夹：" + _files.Root);
                return;
            }

            if (command == "status" || command == "状态")
            {
                PrintStatusLine();
                return;
            }

            if (command == "quit" || command == "exit" || command == "退出")
            {
                RequestQuit();
                return;
            }

            Console.WriteLine("  未知命令：" + command + "，输入 help 查看帮助");
        }

        private void PrintStatusLine()
        {
            ClientWebSocket ws = _ws;
            bool connected = ws != null && ws.State == WebSocketState.Open;
            Console.WriteLine(
                "  状态：" + (connected ? "已连接" : "未连接") +
                " · 会话：" + (_viewerActive ? "远程中" : "空闲") +
                " · 帧率上限：" + _fps + " fps"
            );
        }

        private void PrintBanner()
        {
            Console.WriteLine();
            Console.WriteLine("  ╔══════════════════════════════════════════════╗");
            Console.WriteLine("  ║          曜阳远控 · Windows 主机端           ║");
            Console.WriteLine("  ╚══════════════════════════════════════════════╝");
            Console.WriteLine();
            PrintIdentity();
            Console.WriteLine("  服务器：" + _config.ServerUrl);
            Console.WriteLine("  配置文件：" + Config.ConfigPath);
            Console.WriteLine("  共享目录：" + _files.Root);
            Console.WriteLine();
            Console.WriteLine("  保持本窗口运行，在浏览器中输入设备号和密码即可连接。");
            Console.WriteLine("  输入 help 查看更多命令。");
            Console.WriteLine();
        }

        private void PrintIdentity()
        {
            Console.WriteLine("  设备号：" + _config.DeviceId.Substring(0, 3) + " " +
                              _config.DeviceId.Substring(3, 3) + " " + _config.DeviceId.Substring(6, 3));
            Console.WriteLine("  访问密码：" + _config.Password);
            Console.WriteLine("  设备名称：" + _config.Name);
        }

        private Dictionary<string, object> ParseObject(string json)
        {
            Dictionary<string, object> result = _json.Deserialize<Dictionary<string, object>>(json);
            if (result == null) result = new Dictionary<string, object>();
            return result;
        }

        private static string GetString(Dictionary<string, object> obj, string key)
        {
            object value;
            if (obj != null && obj.TryGetValue(key, out value) && value != null) return Convert.ToString(value);
            return "";
        }

        private static int GetInt(Dictionary<string, object> obj, string key, int fallback)
        {
            object value;
            if (obj != null && obj.TryGetValue(key, out value) && value != null)
            {
                try
                {
                    return Convert.ToInt32(value);
                }
                catch
                {
                }
            }
            return fallback;
        }

        private static long GetLong(Dictionary<string, object> obj, string key, long fallback)
        {
            object value;
            if (obj != null && obj.TryGetValue(key, out value) && value != null)
            {
                try
                {
                    return Convert.ToInt64(value);
                }
                catch
                {
                }
            }
            return fallback;
        }

        private static double GetDouble(Dictionary<string, object> obj, string key, double fallback)
        {
            object value;
            if (obj != null && obj.TryGetValue(key, out value) && value != null)
            {
                try
                {
                    return Convert.ToDouble(value);
                }
                catch
                {
                }
            }
            return fallback;
        }

        private static bool GetBool(Dictionary<string, object> obj, string key)
        {
            object value;
            if (obj != null && obj.TryGetValue(key, out value) && value != null)
            {
                try
                {
                    return Convert.ToBoolean(value);
                }
                catch
                {
                }
            }
            return false;
        }

        private static string Describe(Exception ex)
        {
            if (ex == null) return "未知错误";
            if (ex is AggregateException)
            {
                AggregateException aggregate = (AggregateException)ex;
                if (aggregate.InnerExceptions.Count > 0) return aggregate.InnerExceptions[0].Message;
            }
            if (ex.InnerException != null) return ex.Message + " / " + ex.InnerException.Message;
            return ex.Message;
        }

        internal static void WriteU16(byte[] buffer, int offset, int value)
        {
            buffer[offset] = (byte)((value >> 8) & 0xff);
            buffer[offset + 1] = (byte)(value & 0xff);
        }

        internal static void WriteU32(byte[] buffer, int offset, uint value)
        {
            buffer[offset] = (byte)((value >> 24) & 0xff);
            buffer[offset + 1] = (byte)((value >> 16) & 0xff);
            buffer[offset + 2] = (byte)((value >> 8) & 0xff);
            buffer[offset + 3] = (byte)(value & 0xff);
        }
    }

    internal static class InputInjector
    {
        private const int INPUT_MOUSE = 0;
        private const int INPUT_KEYBOARD = 1;
        private const uint MOUSEEVENTF_MOVE = 0x0001;
        private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        private const uint MOUSEEVENTF_LEFTUP = 0x0004;
        private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
        private const uint MOUSEEVENTF_RIGHTUP = 0x0010;
        private const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
        private const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
        private const uint MOUSEEVENTF_WHEEL = 0x0800;
        private const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
        private const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
        private const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
        private const uint KEYEVENTF_KEYUP = 0x0002;
        private const uint KEYEVENTF_UNICODE = 0x0004;

        [StructLayout(LayoutKind.Sequential)]
        private struct INPUT
        {
            public int type;
            public InputUnion U;
        }

        [StructLayout(LayoutKind.Explicit)]
        private struct InputUnion
        {
            [FieldOffset(0)]
            public MOUSEINPUT mi;
            [FieldOffset(0)]
            public KEYBDINPUT ki;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MOUSEINPUT
        {
            public int dx;
            public int dy;
            public uint mouseData;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

        [DllImport("user32.dll")]
        private static extern uint MapVirtualKey(uint uCode, uint uMapType);

        [DllImport("user32.dll")]
        private static extern int GetSystemMetrics(int nIndex);

        public static void MouseMove(int x, int y, int monitorIndex, double scale)
        {
            Screen[] screens = Screen.AllScreens;
            if (screens.Length == 0) return;
            if (monitorIndex < 0 || monitorIndex >= screens.Length) monitorIndex = 0;
            Rectangle bounds = screens[monitorIndex].Bounds;
            if (scale <= 0.05) scale = 1;

            double realX = x / scale;
            double realY = y / scale;
            if (realX < 0) realX = 0;
            if (realY < 0) realY = 0;
            if (realX > bounds.Width - 1) realX = bounds.Width - 1;
            if (realY > bounds.Height - 1) realY = bounds.Height - 1;

            int virtualX = GetSystemMetrics(76);
            int virtualY = GetSystemMetrics(77);
            int virtualW = GetSystemMetrics(78);
            int virtualH = GetSystemMetrics(79);
            if (virtualW <= 0 || virtualH <= 0) return;

            int absoluteX = (int)Math.Round((bounds.X + realX) * 65535.0 / Math.Max(1, virtualW - 1));
            int absoluteY = (int)Math.Round((bounds.Y + realY) * 65535.0 / Math.Max(1, virtualH - 1));

            INPUT input = new INPUT();
            input.type = INPUT_MOUSE;
            input.U.mi.dx = absoluteX;
            input.U.mi.dy = absoluteY;
            input.U.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
            SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT)));
        }

        public static void MouseButton(int button, bool down)
        {
            INPUT input = new INPUT();
            input.type = INPUT_MOUSE;
            if (button == 2)
            {
                input.U.mi.dwFlags = down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP;
            }
            else if (button == 1)
            {
                input.U.mi.dwFlags = down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP;
            }
            else
            {
                input.U.mi.dwFlags = down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP;
            }
            SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT)));
        }

        public static void Wheel(int notches)
        {
            if (notches == 0) notches = 1;
            if (notches > 12) notches = 12;
            if (notches < -12) notches = -12;
            INPUT input = new INPUT();
            input.type = INPUT_MOUSE;
            input.U.mi.mouseData = unchecked((uint)(notches * 120));
            input.U.mi.dwFlags = MOUSEEVENTF_WHEEL;
            SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT)));
        }

        public static void Key(int vk, bool down, bool extended)
        {
            if (vk <= 0) return;
            INPUT input = new INPUT();
            input.type = INPUT_KEYBOARD;
            input.U.ki.wVk = (ushort)vk;
            input.U.ki.wScan = (ushort)MapVirtualKey((uint)vk, 0);
            input.U.ki.dwFlags = (down ? 0 : KEYEVENTF_KEYUP) | (extended ? KEYEVENTF_EXTENDEDKEY : 0);
            SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT)));
        }

        public static void Text(string text)
        {
            if (string.IsNullOrEmpty(text)) return;
            if (text.Length > 4000) text = text.Substring(0, 4000);

            Task.Run(delegate
            {
                int count = 0;
                foreach (char c in text)
                {
                    INPUT down = new INPUT();
                    down.type = INPUT_KEYBOARD;
                    down.U.ki.wVk = 0;
                    down.U.ki.wScan = c;
                    down.U.ki.dwFlags = KEYEVENTF_UNICODE;

                    INPUT up = new INPUT();
                    up.type = INPUT_KEYBOARD;
                    up.U.ki.wVk = 0;
                    up.U.ki.wScan = c;
                    up.U.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;

                    SendInput(2, new INPUT[] { down, up }, Marshal.SizeOf(typeof(INPUT)));
                    count++;
                    if (count % 40 == 0) Thread.Sleep(12);
                }
            });
        }
    }

    internal sealed class ClipboardSync
    {
        private readonly BlockingCollection<string> _incoming = new BlockingCollection<string>();
        private readonly Action<string> _onLocalText;
        private readonly object _sync = new object();
        private Thread _thread;
        private volatile bool _stop;
        private volatile bool _enabled;
        private volatile bool _snapshotRequested;
        private string _lastSeen = "";
        private string _lastApplied = "";

        public ClipboardSync(Action<string> onLocalText)
        {
            _onLocalText = onLocalText;
        }

        public bool Enabled
        {
            get { return _enabled; }
            set { _enabled = value; }
        }

        public void Start()
        {
            if (_thread != null) return;
            _thread = new Thread(Loop);
            _thread.IsBackground = true;
            _thread.SetApartmentState(ApartmentState.STA);
            _thread.Name = "clipboard-sync";
            _thread.Start();
        }

        public void Stop()
        {
            _stop = true;
            try
            {
                _incoming.CompleteAdding();
            }
            catch
            {
            }
        }

        public void SetRemoteText(string text)
        {
            if (text == null) return;
            if (text.Length > 200000) text = text.Substring(0, 200000);
            try
            {
                _incoming.Add(text);
            }
            catch
            {
            }
        }

        public void RequestSnapshot()
        {
            _snapshotRequested = true;
        }

        private void Loop()
        {
            while (!_stop)
            {
                string incoming;
                try
                {
                    if (_incoming.TryTake(out incoming, 60))
                    {
                        Apply(incoming);
                    }
                }
                catch
                {
                }

                if (_snapshotRequested)
                {
                    _snapshotRequested = false;
                    try
                    {
                        if (_enabled && Clipboard.ContainsText(TextDataFormat.UnicodeText))
                        {
                            string current = Clipboard.GetText(TextDataFormat.UnicodeText);
                            if (!string.IsNullOrEmpty(current))
                            {
                                _lastSeen = current;
                                _lastApplied = "";
                                _onLocalText(current);
                            }
                        }
                    }
                    catch
                    {
                    }
                }

                try
                {
                    if (Clipboard.ContainsText(TextDataFormat.UnicodeText))
                    {
                        string text = Clipboard.GetText(TextDataFormat.UnicodeText);
                        if (text != null && text.Length > 200000) text = text.Substring(0, 200000);
                        if (text != _lastSeen)
                        {
                            _lastSeen = text;
                            if (text != _lastApplied && _enabled && !string.IsNullOrEmpty(text))
                            {
                                _onLocalText(text);
                            }
                            _lastApplied = "";
                        }
                    }
                }
                catch
                {
                }
            }
        }

        private void Apply(string text)
        {
            try
            {
                Clipboard.SetText(text);
                _lastSeen = text;
                _lastApplied = text;
            }
            catch (Exception ex)
            {
                Log.Write("写入剪贴板失败：" + ex.Message);
            }
        }
    }

    internal sealed class FileService
    {
        private readonly Action<Dictionary<string, object>> _send;
        private readonly object _sync = new object();
        private readonly Dictionary<int, UploadSession> _uploads = new Dictionary<int, UploadSession>();
        private readonly SemaphoreSlim _downloadLock = new SemaphoreSlim(1, 1);
        private string _root;

        public FileService(Action<Dictionary<string, object>> send)
        {
            _send = send;
        }

        public string Root
        {
            get
            {
                if (_root == null)
                {
                    _root = Path.Combine(
                        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                        "Downloads",
                        "YaoyangRemote"
                    );
                }
                return _root;
            }
        }

        public void EnsureRoot()
        {
            try
            {
                Directory.CreateDirectory(Root);
            }
            catch (Exception ex)
            {
                Log.Write("创建共享目录失败：" + ex.Message);
            }
        }

        public void OpenFolder()
        {
            try
            {
                EnsureRoot();
                Process.Start("explorer.exe", "\"" + Root + "\"");
            }
            catch (Exception ex)
            {
                Log.Write("打开共享目录失败：" + ex.Message);
            }
        }

        public string Resolve(string relative)
        {
            string clean = (relative == null ? "" : relative).Replace('/', Path.DirectorySeparatorChar);
            clean = clean.TrimStart(Path.DirectorySeparatorChar);
            string full = Path.GetFullPath(Path.Combine(Root, clean));
            string root = Path.GetFullPath(Root);
            if (!full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(full, root, StringComparison.OrdinalIgnoreCase))
            {
                throw new UnauthorizedAccessException("路径超出共享目录");
            }
            return full;
        }

        public void List(string requestId, string relative)
        {
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["type"] = "file-list-result";
            result["requestId"] = requestId;
            result["path"] = relative == null ? "" : relative.Replace('\\', '/');
            result["root"] = Root;
            try
            {
                EnsureRoot();
                string full = Resolve(relative);
                if (!Directory.Exists(full)) throw new DirectoryNotFoundException("目录不存在");
                List<Dictionary<string, object>> entries = new List<Dictionary<string, object>>();
                DirectoryInfo dir = new DirectoryInfo(full);
                FileSystemInfo[] items = dir.GetFileSystemInfos();
                Array.Sort(items, delegate(FileSystemInfo a, FileSystemInfo b)
                {
                    bool ad = (a.Attributes & FileAttributes.Directory) == FileAttributes.Directory;
                    bool bd = (b.Attributes & FileAttributes.Directory) == FileAttributes.Directory;
                    if (ad != bd) return ad ? -1 : 1;
                    return string.Compare(a.Name, b.Name, StringComparison.CurrentCultureIgnoreCase);
                });
                int count = 0;
                foreach (FileSystemInfo item in items)
                {
                    if (count >= 500) break;
                    if ((item.Attributes & FileAttributes.Hidden) == FileAttributes.Hidden) continue;
                    bool isDir = (item.Attributes & FileAttributes.Directory) == FileAttributes.Directory;
                    long size = 0;
                    if (!isDir)
                    {
                        try
                        {
                            size = ((FileInfo)item).Length;
                        }
                        catch
                        {
                        }
                    }
                    Dictionary<string, object> entry = new Dictionary<string, object>();
                    entry["name"] = item.Name;
                    entry["dir"] = isDir;
                    entry["size"] = size;
                    entry["modified"] = item.LastWriteTimeUtc.ToString("o");
                    entries.Add(entry);
                    count++;
                }
                result["entries"] = entries;
                result["ok"] = true;
            }
            catch (Exception ex)
            {
                result["ok"] = false;
                result["error"] = ex.Message;
            }
            _send(result);
        }

        public void BeginUpload(int id, string name, long size)
        {
            Dictionary<string, object> reply = new Dictionary<string, object>();
            reply["type"] = "file-accept";
            reply["id"] = id;
            try
            {
                if (id == 0) throw new Exception("传输编号无效");
                if (size < 0 || size > 4L * 1024 * 1024 * 1024) throw new Exception("文件超过 4 GB 限制");
                string safeName = Path.GetFileName(name);
                if (string.IsNullOrEmpty(safeName)) safeName = "upload.bin";
                foreach (char c in Path.GetInvalidFileNameChars())
                {
                    safeName = safeName.Replace(c, '_');
                }
                EnsureRoot();
                string path = UniquePath(Path.Combine(Root, safeName));
                FileStream stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 64 * 1024, true);
                UploadSession session = new UploadSession();
                session.Id = id;
                session.Name = Path.GetFileName(path);
                session.Path = path;
                session.Expected = size;
                session.Received = 0;
                session.Stream = stream;
                lock (_sync)
                {
                    UploadSession old;
                    if (_uploads.TryGetValue(id, out old))
                    {
                        CloseUpload(old);
                    }
                    _uploads[id] = session;
                }
                reply["ok"] = true;
                reply["name"] = session.Name;
                reply["size"] = size;
                Log.Write("开始接收文件：" + session.Name + " (" + FormatSize(size) + ")");
            }
            catch (Exception ex)
            {
                reply["ok"] = false;
                reply["error"] = ex.Message;
            }
            _send(reply);
        }

        public void HandleChunk(byte[] data)
        {
            if (data == null || data.Length < 16) return;
            if (data[0] != 0x53 || data[1] != 0x46) return;
            byte direction = data[2];
            if (direction != 1) return;
            int id = ReadInt32(data, 4);
            int offset = ReadInt32(data, 8);
            int length = ReadInt32(data, 12);
            if (offset < 0 || length < 0 || 16 + length > data.Length) return;

            UploadSession session = null;
            lock (_sync)
            {
                _uploads.TryGetValue(id, out session);
            }
            if (session == null) return;
            try
            {
                if (offset != session.Received) throw new Exception("分块顺序错误");
                session.Stream.Write(data, 16, length);
                session.Received += length;
            }
            catch (Exception ex)
            {
                FailUpload(session, ex.Message);
            }
        }

        public void FinishUpload(int id)
        {
            UploadSession session = null;
            lock (_sync)
            {
                if (_uploads.TryGetValue(id, out session)) _uploads.Remove(id);
            }
            if (session == null) return;

            Dictionary<string, object> reply = new Dictionary<string, object>();
            reply["type"] = "file-saved";
            reply["id"] = id;
            reply["name"] = session.Name;
            try
            {
                session.Stream.Flush();
                long received = session.Received;
                session.Stream.Dispose();
                session.Stream = null;
                if (received != session.Expected)
                {
                    throw new Exception("文件大小不一致，期望 " + session.Expected + " 字节，实际 " + received + " 字节");
                }
                reply["ok"] = true;
                reply["size"] = received;
                reply["path"] = "/" + session.Name;
                Log.Write("文件接收完成：" + session.Name + " (" + FormatSize(received) + ")");
            }
            catch (Exception ex)
            {
                try
                {
                    if (session.Stream != null) session.Stream.Dispose();
                }
                catch
                {
                }
                try
                {
                    File.Delete(session.Path);
                }
                catch
                {
                }
                reply["ok"] = false;
                reply["error"] = ex.Message;
                Log.Write("文件接收失败：" + ex.Message);
            }
            _send(reply);
        }

        public void CancelUpload(int id)
        {
            UploadSession session = null;
            lock (_sync)
            {
                if (_uploads.TryGetValue(id, out session)) _uploads.Remove(id);
            }
            if (session != null)
            {
                CloseUpload(session);
                try
                {
                    File.Delete(session.Path);
                }
                catch
                {
                }
            }
        }

        public void AbortTransfers()
        {
            List<UploadSession> list = new List<UploadSession>();
            lock (_sync)
            {
                foreach (UploadSession session in _uploads.Values) list.Add(session);
                _uploads.Clear();
            }
            foreach (UploadSession session in list)
            {
                CloseUpload(session);
                try
                {
                    File.Delete(session.Path);
                }
                catch
                {
                }
            }
        }

        public async Task SendFile(string relative, CancellationToken token)
        {
            if (!await _downloadLock.WaitAsync(0))
            {
                SendFileError("已有文件正在下载，请稍后再试");
                return;
            }
            int id = Generator.TransferId();
            try
            {
                string full = Resolve(relative);
                FileInfo info = new FileInfo(full);
                if (!info.Exists) throw new FileNotFoundException("文件不存在");
                if (info.Length > 4L * 1024 * 1024 * 1024) throw new Exception("文件超过 4 GB 限制");

                Dictionary<string, object> begin = new Dictionary<string, object>();
                begin["type"] = "file-begin";
                begin["id"] = id;
                begin["name"] = info.Name;
                begin["size"] = info.Length;
                _send(begin);
                Log.Write("开始发送文件：" + info.Name + " (" + FormatSize(info.Length) + ")");

                using (FileStream stream = new FileStream(full, FileMode.Open, FileAccess.Read, FileShare.Read, 64 * 1024, true))
                {
                    byte[] buffer = new byte[64 * 1024];
                    int offset = 0;
                    int sinceYield = 0;
                    while (true)
                    {
                        if (token.IsCancellationRequested) break;
                        int read = await stream.ReadAsync(buffer, 0, buffer.Length, token);
                        if (read <= 0) break;
                        byte[] chunk = new byte[16 + read];
                        chunk[0] = 0x53;
                        chunk[1] = 0x46;
                        chunk[2] = 2;
                        chunk[3] = 0;
                        WriteInt32(chunk, 4, id);
                        WriteInt32(chunk, 8, offset);
                        WriteInt32(chunk, 12, read);
                        Buffer.BlockCopy(buffer, 0, chunk, 16, read);
                        await SendChunkAsync(chunk, token);
                        offset += read;
                        sinceYield++;
                        if (sinceYield >= 4)
                        {
                            sinceYield = 0;
                            await Task.Delay(4, token);
                        }
                    }
                }

                Dictionary<string, object> end = new Dictionary<string, object>();
                end["type"] = "file-end";
                end["id"] = id;
                end["ok"] = true;
                end["name"] = info.Name;
                _send(end);
                Log.Write("文件发送完成：" + info.Name);
            }
            catch (OperationCanceledException)
            {
            }
            catch (Exception ex)
            {
                SendFileError(ex.Message);
                Log.Write("文件发送失败：" + ex.Message);
            }
            finally
            {
                _downloadLock.Release();
            }
        }

        private Func<byte[], CancellationToken, Task> _sendChunkAsync;

        public void AttachSender(Func<byte[], CancellationToken, Task> sender)
        {
            _sendChunkAsync = sender;
        }

        private async Task SendChunkAsync(byte[] chunk, CancellationToken token)
        {
            if (_sendChunkAsync == null) throw new Exception("文件通道未初始化");
            await _sendChunkAsync(chunk, token);
        }

        private void SendFileError(string message)
        {
            Dictionary<string, object> error = new Dictionary<string, object>();
            error["type"] = "file-error";
            error["message"] = message;
            _send(error);
        }

        private string UniquePath(string path)
        {
            if (!File.Exists(path)) return path;
            string dir = Path.GetDirectoryName(path);
            string name = Path.GetFileNameWithoutExtension(path);
            string ext = Path.GetExtension(path);
            for (int i = 1; i < 1000; i++)
            {
                string candidate = Path.Combine(dir, name + " (" + i + ")" + ext);
                if (!File.Exists(candidate)) return candidate;
            }
            return Path.Combine(dir, name + "-" + Guid.NewGuid().ToString("N").Substring(0, 6) + ext);
        }

        private void FailUpload(UploadSession session, string message)
        {
            lock (_sync)
            {
                _uploads.Remove(session.Id);
            }
            CloseUpload(session);
            try
            {
                File.Delete(session.Path);
            }
            catch
            {
            }
            Dictionary<string, object> error = new Dictionary<string, object>();
            error["type"] = "file-error";
            error["id"] = session.Id;
            error["message"] = message;
            _send(error);
        }

        private void CloseUpload(UploadSession session)
        {
            try
            {
                if (session.Stream != null) session.Stream.Dispose();
            }
            catch
            {
            }
            session.Stream = null;
        }

        public static string FormatSize(long bytes)
        {
            string[] units = new string[] { "B", "KB", "MB", "GB" };
            double value = bytes;
            int unit = 0;
            while (value >= 1024 && unit < units.Length - 1)
            {
                value /= 1024;
                unit++;
            }
            return Math.Round(value, value >= 10 ? 0 : 1) + " " + units[unit];
        }

        private static int ReadInt32(byte[] data, int offset)
        {
            return (data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3];
        }

        private static void WriteInt32(byte[] data, int offset, int value)
        {
            data[offset] = (byte)((value >> 24) & 0xff);
            data[offset + 1] = (byte)((value >> 16) & 0xff);
            data[offset + 2] = (byte)((value >> 8) & 0xff);
            data[offset + 3] = (byte)(value & 0xff);
        }
    }

    internal sealed class UploadSession
    {
        public int Id;
        public string Name;
        public string Path;
        public long Expected;
        public long Received;
        public FileStream Stream;
    }
}
