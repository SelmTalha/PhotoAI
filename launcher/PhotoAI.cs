// Photo AI başlatıcısı (PhotoAI.exe).
// Sunucuyu ve tepsi simgesini (tray.ps1) pencere açmadan başlatır; bir .pai dosyası verilirse onu açar.
// Derleme: packaging\build_release.py (Windows'ta hazır gelen .NET Framework csc.exe ile).
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("Photo AI")]
[assembly: AssemblyProduct("Photo AI")]
[assembly: AssemblyCompany("Selim Talha Çağlar")]
[assembly: AssemblyCopyright("Copyright (c) 2026 Selim Talha Çağlar - MIT License")]

static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        string root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        string tray = Path.Combine(root, "tray.ps1");
        string manager = Path.Combine(root, @"ModelManager\ModelManager.exe");
        if (!File.Exists(tray))
        {
            MessageBox.Show("Photo AI dosyaları eksik (tray.ps1 bulunamadı).\n\nKurulumu yeniden çalıştırın.",
                "Photo AI", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }

        // Kurulum yarıda kaldıysa (pencere kapatıldı, bilgisayar kapandı): Model Yöneticisi kaldığı yerden sürdürmeyi önerir.
        string pending = Path.Combine(root, @"server\data\manager\kurulum-suruyor.json");
        if (File.Exists(pending) && File.Exists(manager))
        {
            Process.Start(new ProcessStartInfo(manager, "") { WorkingDirectory = root, UseShellExecute = false });
            return 0;
        }

        // İlk açılış: yerel motor ya da model yoksa kullanıcıya Model Yöneticisi önerilir (uygulama yine açılır).
        string engine = Path.Combine(root, @"engines\fooocus\python_embeded\python.exe");
        string ckpts = Path.Combine(root, @"models\sdxl\checkpoints");
        bool hasModel = Directory.Exists(ckpts) && Directory.GetFiles(ckpts, "*.safetensors").Length > 0;
        string asked = Path.Combine(root, @"server\data\manager\.asked-setup");
        if ((!File.Exists(engine) || !hasModel) && File.Exists(manager) && !File.Exists(asked))
        {
            try { Directory.CreateDirectory(Path.GetDirectoryName(asked)); File.WriteAllText(asked, DateTime.Now.ToString("s")); } catch { }
            var r = MessageBox.Show(
                "Yerel görsel üretimi için SDXL motoru ya da varsayılan model henüz kurulu değil.\n\n" +
                "Model Yöneticisi açılıp eksikler indirilsin mi? (Elle düzenleme ve Gemini motoru bunlar olmadan da çalışır.)",
                "Photo AI", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
            if (r == DialogResult.Yes)
            {
                Process.Start(new ProcessStartInfo(manager, "--tab health") { WorkingDirectory = root, UseShellExecute = false });
            }
        }

        string ps = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), @"WindowsPowerShell\v1.0\powershell.exe");
        string arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + tray + "\"";
        if (args.Length > 0 && args[0].Length > 0)
        {
            arguments += " -OpenFile \"" + args[0].Replace("\"", "") + "\"";
        }
        var psi = new ProcessStartInfo(ps, arguments)
        {
            WorkingDirectory = root,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden,
        };
        try
        {
            Process.Start(psi);
        }
        catch (Exception e)
        {
            MessageBox.Show("Photo AI başlatılamadı:\n" + e.Message, "Photo AI", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        return 0;
    }
}
