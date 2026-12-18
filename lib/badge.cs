using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using System.Text;

/// <summary>
/// Draws a small black circular badge with a white number and sets it as the
/// Windows taskbar overlay icon of the DeepSeek Harness window.
/// </summary>
public static class DshTaskbarBadge
{
    [ComImport, Guid("56FDF344-FD6D-11d0-958A-006097C9A090")]
    private class TaskbarList { }

    [ComImport, Guid("ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ITaskbarList3
    {
        [PreserveSig] int HrInit();
        [PreserveSig] int AddTab(IntPtr hwnd);
        [PreserveSig] int DeleteTab(IntPtr hwnd);
        [PreserveSig] int ActivateTab(IntPtr hwnd);
        [PreserveSig] int SetActiveAlt(IntPtr hwnd);
        [PreserveSig] int MarkFullscreenWindow(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool fFullscreen);
        [PreserveSig] int SetProgressValue(IntPtr hwnd, ulong ullCompleted, ulong ullTotal);
        [PreserveSig] int SetProgressState(IntPtr hwnd, int tbpFlags);
        [PreserveSig] int RegisterTab(IntPtr hwndTab, IntPtr hwndMDI);
        [PreserveSig] int UnregisterTab(IntPtr hwndTab);
        [PreserveSig] int SetTabOrder(IntPtr hwndTab, IntPtr hwndInsertBefore);
        [PreserveSig] int SetTabActive(IntPtr hwndTab, IntPtr hwndMDI, int dwReserved);
        [PreserveSig] int ThumbBarAddButtons(IntPtr hwnd, uint cButtons, IntPtr pButtons);
        [PreserveSig] int ThumbBarUpdateButtons(IntPtr hwnd, uint cButtons, IntPtr pButtons);
        [PreserveSig] int ThumbBarSetImageList(IntPtr hwnd, IntPtr himl);
        [PreserveSig] int SetOverlayIcon(IntPtr hwnd, IntPtr hIcon, [MarshalAs(UnmanagedType.LPWStr)] string pszDescription);
        [PreserveSig] int SetThumbnailTooltip(IntPtr hwnd, [MarshalAs(UnmanagedType.LPWStr)] string pszTip);
        [PreserveSig] int SetThumbnailClip(IntPtr hwnd, IntPtr prcClip);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left, Top, Right, Bottom; }

    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassNameW(IntPtr hwnd, StringBuilder text, int count);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextW(IntPtr hwnd, StringBuilder text, int count);
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr icon);

    private static ITaskbarList3 taskbar;
    private static IntPtr iconHandle = IntPtr.Zero;
    private static IntPtr iconWindow = IntPtr.Zero;

    private static void EnsureTaskbar()
    {
        if (taskbar != null) return;
        var list = (ITaskbarList3)new TaskbarList();
        int hr = list.HrInit();
        if (hr != 0) throw new COMException("ITaskbarList3.HrInit failed", hr);
        taskbar = list;
    }

    private static IntPtr FindMainWindow()
    {
        var pids = new HashSet<uint>();
        foreach (var process in Process.GetProcessesByName("DeepSeek Harness"))
        {
            pids.Add((uint)process.Id);
            process.Dispose();
        }
        if (pids.Count == 0) return IntPtr.Zero;

        IntPtr best = IntPtr.Zero;
        long bestArea = -1;
        EnumWindows((hwnd, lParam) =>
        {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (!pids.Contains(pid) || !IsWindowVisible(hwnd)) return true;

            var cls = new StringBuilder(256);
            GetClassNameW(hwnd, cls, cls.Capacity);
            var className = cls.ToString();
            if (className.IndexOf("Chrome_WidgetWin", StringComparison.Ordinal) < 0) return true;

            var title = new StringBuilder(512);
            GetWindowTextW(hwnd, title, title.Capacity);
            if (title.Length == 0) return true;

            RECT rect;
            if (!GetWindowRect(hwnd, out rect)) return true;
            long area = (long)(rect.Right - rect.Left) * (rect.Bottom - rect.Top);
            if (area > bestArea)
            {
                bestArea = area;
                best = hwnd;
            }
            return true;
        }, IntPtr.Zero);
        return best;
    }

    private static IntPtr CreateBadgeIcon(string text)
    {
        const int size = 32;
        using (var bitmap = new Bitmap(size, size, PixelFormat.Format32bppArgb))
        using (var graphics = Graphics.FromImage(bitmap))
        {
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            graphics.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
            graphics.Clear(Color.Transparent);

            using (var brush = new SolidBrush(Color.Black))
            {
                graphics.FillEllipse(brush, 0, 0, size - 1, size - 1);
            }

            float fontSize;
            if (text.Length <= 1) fontSize = 25f;
            else if (text.Length == 2) fontSize = 20f;
            else fontSize = 14f;

            using (var font = new Font("Segoe UI", fontSize, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var format = new StringFormat())
            using (var white = new SolidBrush(Color.White))
            {
                format.Alignment = StringAlignment.Center;
                format.LineAlignment = StringAlignment.Center;
                format.FormatFlags = StringFormatFlags.NoWrap;
                var layout = new RectangleF(0f, -1.5f, size, size);
                graphics.DrawString(text, font, white, layout, format);
            }

            return bitmap.GetHicon();
        }
    }

    public static string Initialize()
    {
        EnsureTaskbar();
        return "ready";
    }

    /// <summary>
    /// Show the count on the taskbar icon; 0 removes the overlay icon.
    /// </summary>
    public static string SetBadge(int count)
    {
        EnsureTaskbar();
        IntPtr hwnd = FindMainWindow();
        if (hwnd == IntPtr.Zero) throw new InvalidOperationException("DeepSeek Harness window not found");

        if (iconWindow != IntPtr.Zero && iconWindow != hwnd)
        {
            taskbar.SetOverlayIcon(iconWindow, IntPtr.Zero, string.Empty);
            iconWindow = IntPtr.Zero;
        }

        if (count <= 0)
        {
            int hrClear = taskbar.SetOverlayIcon(hwnd, IntPtr.Zero, "No unread messages");
            ReleaseIcon();
            if (hrClear < 0) throw new COMException("SetOverlayIcon failed", hrClear);
            return "cleared";
        }

        string label = count > 99 ? "99+" : count.ToString();
        IntPtr nextIcon = CreateBadgeIcon(label);
        try
        {
            int hr = taskbar.SetOverlayIcon(hwnd, nextIcon, count + " unread messages");
            if (hr < 0) throw new COMException("SetOverlayIcon failed", hr);
        }
        catch
        {
            DestroyIcon(nextIcon);
            throw;
        }

        ReleaseIcon();
        iconHandle = nextIcon;
        iconWindow = hwnd;
        return "shown " + label;
    }

    public static string Clear()
    {
        try
        {
            IntPtr hwnd = iconWindow != IntPtr.Zero ? iconWindow : FindMainWindow();
            if (taskbar != null && hwnd != IntPtr.Zero)
            {
                taskbar.SetOverlayIcon(hwnd, IntPtr.Zero, "No unread messages");
            }
        }
        catch { }
        ReleaseIcon();
        iconWindow = IntPtr.Zero;
        return "cleared";
    }

    private static void ReleaseIcon()
    {
        if (iconHandle != IntPtr.Zero)
        {
            DestroyIcon(iconHandle);
            iconHandle = IntPtr.Zero;
        }
    }
}
