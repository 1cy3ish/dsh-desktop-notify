using System;
using System.Runtime.InteropServices;

/// <summary>
/// Read and write the System.AppUserModel.ID property of a .lnk file.
/// A Start-menu shortcut carrying this property is what gives a Win32 app a toast
/// identity; without it Windows renders the toast but delivers no activation.
/// </summary>
public static class DshAumid
{
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    public struct PROPERTYKEY { public Guid fmtid; public uint pid; }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    public struct PROPVARIANT
    {
        public ushort vt;
        public ushort r1;
        public ushort r2;
        public ushort r3;
        public IntPtr p;
        public IntPtr p2;
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        uint GetCount();
        void GetAt(uint index, out PROPERTYKEY key);
        void GetValue(ref PROPERTYKEY key, out PROPVARIANT value);
        void SetValue(ref PROPERTYKEY key, ref PROPVARIANT value);
        void Commit();
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHGetPropertyStoreFromParsingName(
        string path, IntPtr reserved, uint flags, ref Guid iid, out IPropertyStore store);

    private static PROPERTYKEY AumidKey()
    {
        var key = new PROPERTYKEY();
        key.fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
        key.pid = 5;
        return key;
    }

    private static IPropertyStore Open(string path)
    {
        var iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
        IPropertyStore store;
        int hr = SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, 2, ref iid, out store);
        if (hr != 0 || store == null) throw new COMException("SHGetPropertyStoreFromParsingName", hr);
        return store;
    }

    public static void Set(string path, string value)
    {
        var store = Open(path);
        try
        {
            var key = AumidKey();
            var prop = new PROPVARIANT();
            prop.vt = 31; // VT_LPWSTR
            prop.p = Marshal.StringToCoTaskMemUni(value);
            try
            {
                store.SetValue(ref key, ref prop);
                store.Commit();
            }
            finally
            {
                Marshal.FreeCoTaskMem(prop.p);
            }
        }
        finally
        {
            Marshal.ReleaseComObject(store);
        }
    }

    public static string Get(string path)
    {
        var store = Open(path);
        try
        {
            var key = AumidKey();
            PROPVARIANT prop;
            store.GetValue(ref key, out prop);
            return prop.vt == 31 && prop.p != IntPtr.Zero ? Marshal.PtrToStringUni(prop.p) : string.Empty;
        }
        finally
        {
            Marshal.ReleaseComObject(store);
        }
    }
}
