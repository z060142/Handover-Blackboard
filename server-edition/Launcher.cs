// Handover Blackboard Server: the Windows tray launcher of the server edition.
// It runs the bundled Node with server/server.js, keeps an icon in the tray and opens the board in the
// default browser. Built with the C# compiler that ships with the .NET Framework (C# 5, no newer syntax):
// see scripts/pack-server-exe.mjs.
//
//   (no arguments)  start, or ask the running launcher to open the board
//   --hidden        start without opening the browser (autostart at login)
//   --quit          ask the running launcher to stop the service and exit, and wait for it (installer)
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: System.Reflection.AssemblyTitle("Handover Blackboard Server")]
[assembly: System.Reflection.AssemblyProduct("Handover Blackboard")]

static class Program
{
    public const string Id = "HandoverBlackboardServer";

    [STAThread]
    static void Main(string[] args)
    {
        bool quit = Array.IndexOf(args, "--quit") >= 0;
        bool hidden = Array.IndexOf(args, "--hidden") >= 0;
        bool created;
        Mutex mutex = new Mutex(true, @"Local\" + Id, out created);
        if (!created)
        {
            Signal(quit ? "quit" : "open");
            if (quit)
            {
                // Wait until the running launcher has stopped Node and exited, so its files can be replaced.
                try { if (mutex.WaitOne(20000)) mutex.ReleaseMutex(); }
                catch (AbandonedMutexException) { }
            }
            return;
        }
        if (quit) { mutex.ReleaseMutex(); return; }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new TrayApp(hidden));
        mutex.ReleaseMutex();
        GC.KeepAlive(mutex);
    }

    static void Signal(string what)
    {
        try { EventWaitHandle.OpenExisting(@"Local\" + Id + "." + what).Set(); } catch { }
    }
}

class TrayApp : ApplicationContext
{
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    const string RunName = "Handover Blackboard Server";
    const string Title = "Handover Blackboard";

    readonly string root = AppDomain.CurrentDomain.BaseDirectory;
    // The desktop app's folder (Electron's userData for the package name): both editions use the same boards.
    readonly string userDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "handover-blackboard");
    readonly string dataDir;
    readonly string stateFile;
    readonly bool hidden;
    readonly Control ui = new Control();
    readonly NotifyIcon tray = new NotifyIcon();
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    readonly StringBuilder errors = new StringBuilder();
    Process node;
    string url, key;
    bool attached, quitting;
    Dictionary<string, object> dict, en, zh;

    public TrayApp(bool hidden)
    {
        this.hidden = hidden;
        // BLACKBOARD_DATA (as for server.js) moves the boards and this launcher's own state, e.g. for testing.
        string env = Environment.GetEnvironmentVariable("BLACKBOARD_DATA");
        dataDir = string.IsNullOrEmpty(env) ? Path.Combine(userDir, "data") : Path.GetFullPath(env);
        stateFile = string.IsNullOrEmpty(env) ? Path.Combine(userDir, "server-edition.json") : Path.Combine(dataDir, "server-edition.json");
        IntPtr h = ui.Handle; // create the handle now: other threads post to the UI through it
        LoadLanguage();
        try { tray.Icon = Icon.FromHandle(new Bitmap(Path.Combine(root, @"icons\tray.png")).GetHicon()); }
        catch { tray.Icon = SystemIcons.Application; }
        tray.Text = Title;
        tray.ContextMenuStrip = menu;
        menu.Opening += delegate { LoadLanguage(); BuildMenu(); };
        tray.MouseClick += delegate(object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left && key != null) OpenPage("", ""); };
        BuildMenu();
        tray.Visible = true;
        Listen("open", delegate { if (key != null) OpenPage("", ""); });
        Listen("quit", Quit);
        SystemEvents.SessionEnding += delegate { Quit(); };
        StartNode();
    }

    // ---------- the service ----------

    void StartNode()
    {
        ProcessStartInfo psi = new ProcessStartInfo(Path.Combine(root, @"node\node.exe"), "\"" + Path.Combine(root, @"server\server.js") + "\"");
        psi.WorkingDirectory = root;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardInput = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        psi.StandardOutputEncoding = Encoding.UTF8;
        psi.StandardErrorEncoding = Encoding.UTF8;
        psi.EnvironmentVariables["BLACKBOARD_DATA"] = dataDir;
        psi.EnvironmentVariables["BLACKBOARD_PORT"] = Port().ToString(CultureInfo.InvariantCulture);
        psi.EnvironmentVariables["BLACKBOARD_STDIN_EXIT"] = "1";
        node = new Process();
        node.StartInfo = psi;
        node.EnableRaisingEvents = true;
        node.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) OnOutput(e.Data); };
        node.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) lock (errors) errors.AppendLine(e.Data); };
        node.Exited += delegate { Post(OnExit); };
        try { node.Start(); }
        catch (Exception e) { Fail(e.Message); return; }
        node.BeginOutputReadLine();
        node.BeginErrorReadLine();
    }

    // BLACKBOARD_PORT, else the port set in the desktop app, else 7790.
    int Port()
    {
        int p;
        if (int.TryParse(Environment.GetEnvironmentVariable("BLACKBOARD_PORT"), out p)) return p;
        object v = ReadJson(Path.Combine(userDir, "settings.json"), "port");
        if (v is int) return (int)v;
        return 7790;
    }

    void OnOutput(string line)
    {
        // The server prints the login link to stdout only (never to server.log).
        Match m = Regex.Match(line, @"(https?://\S+?)/#key=([a-f0-9]{48})");
        if (m.Success) { string u = m.Groups[1].Value, k = m.Groups[2].Value; Post(delegate { url = u; key = k; Ready(); }); return; }
        if (line.Contains("already running on")) attached = true;
    }

    void Ready()
    {
        tray.Text = Title + " - " + url;
        Dictionary<string, object> st = ReadState();
        if (!st.ContainsKey("autostart_set")) { SetAutostart(true); st["autostart_set"] = true; WriteState(st); }
        bool prompted = st.ContainsKey("agents_prompted") || true.Equals(ReadJson(Path.Combine(userDir, "settings.json"), "agentsPrompted"));
        if (!prompted)
        {
            // First run: offer to add the MCP server to the user's agents, as the desktop app does.
            st["agents_prompted"] = true;
            WriteState(st);
            OpenPage("admin.html", "agents");
        }
        else if (!hidden) OpenPage("", "");
    }

    void OnExit()
    {
        if (quitting) return;
        quitting = true;
        tray.Visible = false;
        // Another copy (often the desktop app) already serves this port. At login, when both editions start
        // themselves, step aside quietly.
        if (attached) { if (!hidden) MessageBox.Show(T("desktop.error.attached", null), Title, MessageBoxButtons.OK, MessageBoxIcon.Information); }
        else
        {
            string err;
            lock (errors) err = errors.ToString().Trim();
            Match m = Regex.Match(err, @"port (\d+) is used by another program");
            if (m.Success) err = T("desktop.error.portInUse", new string[] { "port", m.Groups[1].Value });
            Fail(err.Length > 0 ? err : "exit code " + node.ExitCode);
        }
        ExitThread();
    }

    void Fail(string why)
    {
        tray.Visible = false;
        MessageBox.Show(T("desktop.error.start", new string[] { "error", why }), Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
        quitting = true;
        Post(ExitThread); // may run before the message loop starts
    }

    void Quit()
    {
        if (quitting) return;
        quitting = true;
        tray.Visible = false;
        // Closing stdin makes the server save the boards and exit (BLACKBOARD_STDIN_EXIT).
        try
        {
            if (node != null && !node.HasExited)
            {
                node.StandardInput.Close();
                if (!node.WaitForExit(5000)) node.Kill();
            }
        }
        catch { }
        ExitThread();
    }

    // ---------- tray ----------

    void BuildMenu()
    {
        menu.Items.Clear();
        bool ready = key != null;
        ToolStripMenuItem open = Item("desktop.tray.open", delegate { OpenPage("", ""); }, ready);
        open.Font = new Font(open.Font, FontStyle.Bold);
        menu.Items.Add(open);
        menu.Items.Add(Item("desktop.tray.admin", delegate { OpenPage("admin.html", ""); }, ready));
        menu.Items.Add(Item("desktop.tray.copyMcp", delegate { try { Clipboard.SetText(url + "/mcp"); } catch { } }, ready));
        menu.Items.Add(new ToolStripSeparator());
        ToolStripMenuItem auto = Item("desktop.tray.autostart", null, true);
        auto.Checked = IsAutostart();
        auto.Click += delegate { SetAutostart(!IsAutostart()); };
        menu.Items.Add(auto);
        menu.Items.Add(Item("desktop.tray.openData", delegate { Directory.CreateDirectory(dataDir); Process.Start("explorer.exe", "\"" + dataDir + "\""); }, true));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(Item("desktop.tray.about", delegate { OpenPage("admin.html", "about"); }, ready));
        menu.Items.Add(Item("desktop.tray.quit", delegate { Quit(); }, true));
    }

    ToolStripMenuItem Item(string k, EventHandler click, bool enabled)
    {
        ToolStripMenuItem it = new ToolStripMenuItem(T(k, null));
        if (click != null) it.Click += click;
        it.Enabled = enabled;
        return it;
    }

    // The key goes in the hash: the page keeps it in localStorage and removes it from the address (public/key.js).
    void OpenPage(string page, string tab)
    {
        if (key == null) return;
        try { Process.Start(url + "/" + page + "#key=" + key + (tab.Length > 0 ? "&" + tab : "")); } catch { }
    }

    bool IsAutostart()
    {
        using (RegistryKey k = Registry.CurrentUser.OpenSubKey(RunKey)) return k != null && k.GetValue(RunName) != null;
    }

    void SetAutostart(bool on)
    {
        try
        {
            using (RegistryKey k = Registry.CurrentUser.CreateSubKey(RunKey))
            {
                if (on) k.SetValue(RunName, "\"" + Application.ExecutablePath + "\" --hidden");
                else k.DeleteValue(RunName, false);
            }
        }
        catch { }
    }

    // ---------- plumbing ----------

    void Post(MethodInvoker fn) { try { ui.BeginInvoke(fn); } catch { } }

    void Listen(string what, MethodInvoker fn)
    {
        EventWaitHandle ev = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\" + Program.Id + "." + what);
        Thread t = new Thread(delegate() { while (true) { ev.WaitOne(); Post(fn); } });
        t.IsBackground = true;
        t.Start();
    }

    static object ReadJson(string file, string name)
    {
        try
        {
            Dictionary<string, object> d = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(file, Encoding.UTF8));
            object v;
            return d != null && d.TryGetValue(name, out v) ? v : null;
        }
        catch { return null; }
    }

    Dictionary<string, object> ReadState()
    {
        try
        {
            Dictionary<string, object> d = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(stateFile, Encoding.UTF8));
            if (d != null) return d;
        }
        catch { }
        return new Dictionary<string, object>();
    }

    void WriteState(Dictionary<string, object> st)
    {
        try { Directory.CreateDirectory(userDir); File.WriteAllText(stateFile, new JavaScriptSerializer().Serialize(st), new UTF8Encoding(false)); } catch { }
    }

    // ---------- language: the same dictionaries and rules as desktop/i18n.js ----------

    void LoadLanguage()
    {
        string dir = Path.Combine(root, @"public\i18n");
        string code = ReadJson(Path.Combine(dataDir, "settings.json"), "language") as string;
        if (code == null || !File.Exists(Path.Combine(dir, code + ".json"))) code = MatchLang(CultureInfo.CurrentUICulture.Name, dir) ?? "zh-TW";
        dict = Dict(dir, code);
        if (en == null) en = Dict(dir, "en");
        if (zh == null) zh = Dict(dir, "zh-TW");
    }

    static string MatchLang(string tag, string dir)
    {
        string[] parts = tag.ToLowerInvariant().Replace('_', '-').Split('-');
        if (parts[0].Length == 0) return null;
        if (parts[0] == "iw") return "he";
        if (parts[0] == "zh")
        {
            if (Array.IndexOf(parts, "hans") >= 0) return "zh-CN";
            if (Array.IndexOf(parts, "hant") >= 0) return "zh-TW";
            return Array.IndexOf(parts, "cn") >= 0 || Array.IndexOf(parts, "sg") >= 0 ? "zh-CN" : "zh-TW";
        }
        foreach (string f in Directory.GetFiles(dir, "*.json"))
        {
            string c = Path.GetFileNameWithoutExtension(f);
            if (string.Equals(c, parts[0], StringComparison.OrdinalIgnoreCase)) return c;
        }
        return null;
    }

    static Dictionary<string, object> Dict(string dir, string code)
    {
        try
        {
            JavaScriptSerializer js = new JavaScriptSerializer();
            js.MaxJsonLength = int.MaxValue;
            return js.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(dir, code + ".json"), Encoding.UTF8));
        }
        catch { return new Dictionary<string, object>(); }
    }

    // vars: name, value, name, value ...
    string T(string k, string[] vars)
    {
        object v = null;
        if (!(dict != null && dict.TryGetValue(k, out v)) && !(en != null && en.TryGetValue(k, out v)) && !(zh != null && zh.TryGetValue(k, out v))) v = k;
        string s = v as string ?? k;
        if (vars != null) for (int i = 0; i + 1 < vars.Length; i += 2) s = s.Replace("{" + vars[i] + "}", vars[i + 1]);
        return s;
    }
}
