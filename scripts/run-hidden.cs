using System;
using System.Text;
using System.Collections.Generic;
using System.Diagnostics;

// run-hidden.exe <exe> [args...]            -- 无控制台启动，等待子进程结束并回传退出码
// run-hidden.exe --cwd <dir> <exe> [args...] -- 同时指定工作目录
// 为什么需要它：2026-12-13 实测本机“隐藏控制台”创建要 9 秒以上，计划任务里
// wscript+hidden-run.vbs / powershell -WindowStyle Hidden 都会挂住几分钟；
// 直接显示控制台又每秒弹窗。GUI 子系统的启动器 + CreateNoWindow 既不建控制台也不弹窗。
static class Program
{
    static int Main(string[] raw)
    {
        var args = new List<string>(raw);
        string cwd = null;
        if (args.Count >= 2 && args[0] == "--cwd") { cwd = args[1]; args.RemoveRange(0, 2); }
        if (args.Count == 0) return 2;

        var psi = new ProcessStartInfo();
        psi.FileName = args[0];
        var sb = new StringBuilder();
        for (int i = 1; i < args.Count; i++)
        {
            if (i > 1) sb.Append(' ');
            string a = args[i];
            if (a.Length == 0 || a.IndexOf(' ') >= 0 || a.IndexOf('\t') >= 0)
                sb.Append('"').Append(a).Append('"');
            else sb.Append(a);
        }
        psi.Arguments = sb.ToString();
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.WorkingDirectory = cwd ?? Environment.CurrentDirectory;
        try
        {
            var p = Process.Start(psi);
            p.WaitForExit();
            return p.ExitCode;
        }
        catch (Exception e)
        {
            try
            {
                System.IO.File.AppendAllText(@"/srv/qq-bridge\logs\run-hidden-errors.log",
                    DateTime.Now.ToString("s") + " " + psi.FileName + " " + psi.Arguments + " -> " + e.Message + Environment.NewLine);
            }
            catch { }
            return 3;
        }
    }
}
