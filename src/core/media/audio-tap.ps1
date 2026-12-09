# JARVIS audio tap: what the PC is playing, for the phone to listen to (phone/listen.js). Started only while a phone listens.
# Two ways to capture (nothing is ever recorded from a microphone):
#   apps:   -Apps chrome,spotify -Pids 1234 → only those apps (each with its child processes), mixed, at 48 kHz. Windows process
#           loopback (Windows 10 2004 or later). Other apps, such as Discord pings, are left out.
#   device: no arguments, or apps mode is not available → everything on the default output device (Windows mixes every app into it).
#   out: one JSON line {"rate":48000,"channels":2,"mode":"apps"}, then raw 16-bit little-endian PCM, stereo interleaved, at that rate, forever.
# While nothing plays Windows delivers no packets, so silence is written by the clock: the stream never stalls.
# Exits when the output device goes away (a new default device) or stdout closes; the caller starts it again.
param([string]$Apps = '', [string]$Pids = '')
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
namespace JvTap {
  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator { int NotImpl1(); [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice dev); }
  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice { [PreserveSig] int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
  [Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioClient {
    [PreserveSig] int Initialize(int shareMode, int streamFlags, long bufferDuration, long periodicity, IntPtr format, IntPtr sessionGuid);
    [PreserveSig] int GetBufferSize(out uint frames);
    [PreserveSig] int GetStreamLatency(out long latency);
    [PreserveSig] int GetCurrentPadding(out uint frames);
    [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
    [PreserveSig] int GetMixFormat(out IntPtr format);
    [PreserveSig] int GetDevicePeriod(out long def, out long min);
    [PreserveSig] int Start();
    [PreserveSig] int Stop();
    [PreserveSig] int Reset();
    [PreserveSig] int SetEventHandle(IntPtr h);
    [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object o);
  }
  [Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioCaptureClient {
    [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition);
    [PreserveSig] int ReleaseBuffer(uint frames);
    [PreserveSig] int GetNextPacketSize(out uint frames);
  }
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }

  // Process loopback (apps mode)
  [ComImport, Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAgileObject { }
  [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IActivateAudioInterfaceAsyncOperation { [PreserveSig] int GetActivateResult(out int hr, [MarshalAs(UnmanagedType.IUnknown)] out object iface); }
  [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IActivateAudioInterfaceCompletionHandler { [PreserveSig] int ActivateCompleted(IActivateAudioInterfaceAsyncOperation op); }
  class Activated : IActivateAudioInterfaceCompletionHandler, IAgileObject {
    public readonly ManualResetEvent Done = new ManualResetEvent(false);
    public int ActivateCompleted(IActivateAudioInterfaceAsyncOperation op) { Done.Set(); return 0; }
  }
  [StructLayout(LayoutKind.Sequential)] struct LoopbackParams { public int Type; public uint Pid; public int Mode; }   // AUDIOCLIENT_ACTIVATION_PARAMS
  [StructLayout(LayoutKind.Sequential)] struct BlobVariant { public ushort Vt; public ushort R1, R2, R3; public uint Size; public IntPtr Data; }   // PROPVARIANT VT_BLOB

  // One app's audio, captured on its own thread, waiting for the mixer.
  class Source {
    public readonly uint Pid; public short[] Buf = new short[48000 * 2];   // up to a second, stereo
    public int Count; public readonly object Lock = new object();
    public volatile bool Ok, Dead; public volatile string Error;
    public readonly ManualResetEvent Ready = new ManualResetEvent(false);
    public Source(uint pid) { Pid = pid; }
  }

  public static class Tap {
    const int LOOPBACK = 0x00020000, SILENT = 0x2, EVENTS = 0x00040000, AUTOCONVERT = unchecked((int)0x80000000), SRC_QUALITY = 0x08000000;
    const int RATE = 48000;

    [DllImport("Mmdevapi.dll", ExactSpelling = true)]
    static extern int ActivateAudioInterfaceAsync([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid iid, IntPtr args, IActivateAudioInterfaceCompletionHandler done, out IActivateAudioInterfaceAsyncOperation op);

    static void Capture(Source s) {
      try {
        var lp = new LoopbackParams { Type = 1, Pid = s.Pid, Mode = 0 };   // process loopback, include the process tree
        IntPtr lpp = Marshal.AllocHGlobal(Marshal.SizeOf(lp)); Marshal.StructureToPtr(lp, lpp, false);
        var bv = new BlobVariant { Vt = 65, Size = (uint)Marshal.SizeOf(lp), Data = lpp };
        IntPtr bvp = Marshal.AllocHGlobal(Marshal.SizeOf(bv)); Marshal.StructureToPtr(bv, bvp, false);
        var done = new Activated(); var iid = typeof(IAudioClient).GUID; IActivateAudioInterfaceAsyncOperation op;
        Marshal.ThrowExceptionForHR(ActivateAudioInterfaceAsync("VAD\\Process_Loopback", ref iid, bvp, done, out op));
        if (!done.Done.WaitOne(5000)) throw new Exception("activation timed out");
        int hr; object o; Marshal.ThrowExceptionForHR(op.GetActivateResult(out hr, out o)); Marshal.ThrowExceptionForHR(hr);
        var client = (IAudioClient)o;
        IntPtr fmt = Marshal.AllocHGlobal(18);   // WAVEFORMATEX: 48 kHz, 16-bit, stereo PCM (Windows converts to it)
        Marshal.WriteInt16(fmt, 0, 1); Marshal.WriteInt16(fmt, 2, 2); Marshal.WriteInt32(fmt, 4, RATE); Marshal.WriteInt32(fmt, 8, RATE * 4);
        Marshal.WriteInt16(fmt, 12, 4); Marshal.WriteInt16(fmt, 14, 16); Marshal.WriteInt16(fmt, 16, 0);
        Marshal.ThrowExceptionForHR(client.Initialize(0, LOOPBACK | EVENTS | AUTOCONVERT | SRC_QUALITY, 200000, 0, fmt, IntPtr.Zero));
        var ev = new AutoResetEvent(false);
        Marshal.ThrowExceptionForHR(client.SetEventHandle(ev.SafeWaitHandle.DangerousGetHandle()));
        var cid = typeof(IAudioCaptureClient).GUID; object co;
        Marshal.ThrowExceptionForHR(client.GetService(ref cid, out co));
        var cap = (IAudioCaptureClient)co;
        Marshal.ThrowExceptionForHR(client.Start());
        s.Ok = true; s.Ready.Set();
        var tmp = new short[RATE * 2];
        while (true) {
          ev.WaitOne(100);
          while (true) {
            uint n; Marshal.ThrowExceptionForHR(cap.GetNextPacketSize(out n));
            if (n == 0) break;
            IntPtr data; uint frames, flags; ulong dp, qp;
            Marshal.ThrowExceptionForHR(cap.GetBuffer(out data, out frames, out flags, out dp, out qp));
            int add = (int)Math.Min(frames, (uint)RATE) * 2;
            if ((flags & SILENT) != 0) Array.Clear(tmp, 0, add); else Marshal.Copy(data, tmp, 0, add);
            Marshal.ThrowExceptionForHR(cap.ReleaseBuffer(frames));
            lock (s.Lock) {
              if (s.Count + add > s.Buf.Length) { int drop = s.Count + add - s.Buf.Length; Array.Copy(s.Buf, drop, s.Buf, 0, s.Count - drop); s.Count -= drop; }
              Array.Copy(tmp, 0, s.Buf, s.Count, add); s.Count += add;
            }
          }
        }
      } catch (Exception e) { s.Error = e.Message; s.Dead = true; s.Ready.Set(); }
    }

    // Apps mode. Returns false (nothing written) when no app could be captured, so the caller falls back to device mode.
    public static bool RunApps(uint[] pids) {
      var sources = new System.Collections.Generic.List<Source>();
      foreach (var pid in pids) {
        var s = new Source(pid); sources.Add(s);
        var t = new Thread(() => Capture(s)); t.IsBackground = true; t.SetApartmentState(ApartmentState.MTA); t.Start();
      }
      int ok = 0;
      foreach (var s in sources) { s.Ready.WaitOne(6000); if (s.Ok) ok++; else Console.Error.WriteLine("apps: pid " + s.Pid + ": " + (s.Error ?? "no answer")); }
      if (ok == 0) return false;
      var stdout = Console.OpenStandardOutput();
      var head = System.Text.Encoding.UTF8.GetBytes("{\"rate\":" + RATE + ",\"channels\":2,\"mode\":\"apps\"}\n");
      stdout.Write(head, 0, head.Length); stdout.Flush();
      var clock = Stopwatch.StartNew();
      long written = 0;
      var mix = new int[RATE * 2]; var outb = new byte[RATE * 4];
      int keep = RATE * 2 * 60 / 1000, most = RATE * 2 * 300 / 1000;   // 60 ms behind the clock for late packets; never more than 300 ms queued
      while (true) {
        long due = clock.ElapsedMilliseconds * RATE / 1000 - RATE * 60 / 1000;
        int f = (int)Math.Min(due - written, RATE);
        if (f > 0) {
          int want = f * 2;
          Array.Clear(mix, 0, want);
          foreach (var s in sources) {
            lock (s.Lock) {
              if (s.Count - want > most) { int drop = s.Count - want - keep; Array.Copy(s.Buf, drop, s.Buf, 0, s.Count - drop); s.Count -= drop; }   // drifted ahead
              int take = Math.Min(s.Count, want);
              for (int i = 0; i < take; i++) mix[i] += s.Buf[i];
              Array.Copy(s.Buf, take, s.Buf, 0, s.Count - take); s.Count -= take;
            }
          }
          for (int i = 0; i < want; i++) { int v = Math.Max(-32768, Math.Min(32767, mix[i])); outb[i * 2] = (byte)v; outb[i * 2 + 1] = (byte)(v >> 8); }
          stdout.Write(outb, 0, want * 2); stdout.Flush();
          written += f;
        }
        Thread.Sleep(10);
      }
    }

    static readonly Guid FloatSub = new Guid("00000003-0000-0010-8000-00aa00389b71");
    static readonly Guid PcmSub = new Guid("00000001-0000-0010-8000-00aa00389b71");

    public static void Run() {
      var en = (IMMDeviceEnumerator)new MMDeviceEnumerator();
      IMMDevice dev; Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out dev));   // render, multimedia
      object o; var iid = typeof(IAudioClient).GUID;
      Marshal.ThrowExceptionForHR(dev.Activate(ref iid, 23, IntPtr.Zero, out o));
      var client = (IAudioClient)o;
      IntPtr fmt; Marshal.ThrowExceptionForHR(client.GetMixFormat(out fmt));
      // WAVEFORMATEX: tag, channels, rate, avgBytes, blockAlign, bits, cbSize; EXTENSIBLE adds validBits, mask, subformat GUID at 24
      int tag = Marshal.ReadInt16(fmt, 0), channels = Marshal.ReadInt16(fmt, 2), rate = Marshal.ReadInt32(fmt, 4), block = Marshal.ReadInt16(fmt, 12), bits = Marshal.ReadInt16(fmt, 14);
      bool isFloat = tag == 3;
      if (tag == unchecked((short)0xFFFE)) { var sub = new byte[16]; Marshal.Copy(IntPtr.Add(fmt, 24), sub, 0, 16); var g = new Guid(sub); isFloat = g == FloatSub; if (!isFloat && g != PcmSub) throw new Exception("unsupported mix format"); }
      if (isFloat ? bits != 32 : bits != 16 && bits != 24 && bits != 32) throw new Exception("unsupported sample size " + bits);
      Marshal.ThrowExceptionForHR(client.Initialize(0, LOOPBACK, 10000000, 0, fmt, IntPtr.Zero));   // shared, 1 s buffer
      var cid = typeof(IAudioCaptureClient).GUID; object co;
      Marshal.ThrowExceptionForHR(client.GetService(ref cid, out co));
      var cap = (IAudioCaptureClient)co;

      var stdout = Console.OpenStandardOutput();
      var head = System.Text.Encoding.UTF8.GetBytes("{\"rate\":" + rate + ",\"channels\":2,\"mode\":\"device\"}\n");
      stdout.Write(head, 0, head.Length); stdout.Flush();

      Marshal.ThrowExceptionForHR(client.Start());
      var clock = Stopwatch.StartNew();
      long written = 0;                       // frames sent since start
      int bytesPer = bits / 8;
      var raw = new byte[block * rate];       // up to a second of device frames
      var pcm = new byte[4 * rate];           // up to a second of 16-bit stereo
      while (true) {
        uint n; Marshal.ThrowExceptionForHR(cap.GetNextPacketSize(out n));
        if (n == 0) {
          // nothing from Windows: fill with silence up to the clock, keeping a 60 ms margin for a late packet
          long due = clock.ElapsedMilliseconds * rate / 1000 - rate * 60 / 1000;
          if (due > written) { int f = (int)Math.Min(due - written, rate); Array.Clear(pcm, 0, f * 4); stdout.Write(pcm, 0, f * 4); stdout.Flush(); written += f; }
          Thread.Sleep(10);
          continue;
        }
        IntPtr data; uint frames, flags; ulong dp, qp;
        Marshal.ThrowExceptionForHR(cap.GetBuffer(out data, out frames, out flags, out dp, out qp));
        int fr = (int)Math.Min(frames, (uint)rate);
        if ((flags & SILENT) != 0) Array.Clear(pcm, 0, fr * 4);
        else {
          Marshal.Copy(data, raw, 0, fr * block);
          for (int i = 0; i < fr; i++) {
            for (int c = 0; c < 2; c++) {
              int ch = Math.Min(c, channels - 1), at = i * block + ch * bytesPer;   // mono: both sides; more than two: the front pair
              int s;
              if (isFloat) { float v = BitConverter.ToSingle(raw, at); s = (int)Math.Round(Math.Max(-1f, Math.Min(1f, v)) * 32767f); }
              else s = (short)(raw[at + bytesPer - 2] | (raw[at + bytesPer - 1] << 8));   // integer PCM: its top 16 bits
              pcm[i * 4 + c * 2] = (byte)s; pcm[i * 4 + c * 2 + 1] = (byte)(s >> 8);
            }
          }
        }
        Marshal.ThrowExceptionForHR(cap.ReleaseBuffer(frames));
        stdout.Write(pcm, 0, fr * 4); stdout.Flush();
        written += fr;
      }
    }
  }
}
'@

# Apps mode: the top process of each named app (a browser's audio comes from one of its children) plus the given ids.
$ids = @()
foreach ($p in ($Pids -split ',')) { $n = 0; if ([int]::TryParse($p.Trim(), [ref]$n) -and $n -gt 0) { $ids += [uint32]$n } }
$names = @($Apps -split ',' | ForEach-Object { $_.Trim().ToLower() -replace '\.exe$', '' } | Where-Object { $_ })
if ($names.Count) {
  $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name)
  foreach ($name in $names) {
    $mine = @($all | Where-Object { $_.Name -ieq "$name.exe" })
    $set = @{}; foreach ($m in $mine) { $set[[uint32]$m.ProcessId] = $true }
    foreach ($m in $mine) { if (-not $set.ContainsKey([uint32]$m.ParentProcessId)) { $ids += [uint32]$m.ProcessId } }
  }
}
$ids = @($ids | Select-Object -Unique)
if ($ids.Count) {
  if ([JvTap.Tap]::RunApps([uint32[]]$ids)) { exit 0 }
  [Console]::Error.WriteLine('apps mode is not available here: capturing the whole output device')
}
[JvTap.Tap]::Run()
