# JARVIS audio tap: what the PC is playing, for the phone to listen to (phone/listen.js). Started only while a phone listens.
# WASAPI loopback capture of the default output device (Windows mixes every app into it; nothing is recorded from a microphone).
#   out: one JSON line {"rate":48000,"channels":2}, then raw 16-bit little-endian PCM, stereo interleaved, at that rate, forever.
# While nothing plays Windows delivers no packets, so silence is written by the clock: the stream never stalls.
# Exits when the output device goes away (a new default device) or stdout closes; the caller starts it again.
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

  public static class Tap {
    const int LOOPBACK = 0x00020000, SILENT = 0x2;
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
      var head = System.Text.Encoding.UTF8.GetBytes("{\"rate\":" + rate + ",\"channels\":2}\n");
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

[JvTap.Tap]::Run()
