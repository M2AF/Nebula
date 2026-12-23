using System;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using System.Text.RegularExpressions;
[ComImport,Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")] class ActivationManager {}
[ComImport,Guid("2E941141-7F97-4756-BA1D-9DECDE894A3D"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface Activation {
 void ActivateApplication([MarshalAs(UnmanagedType.LPWStr)]string id,[MarshalAs(UnmanagedType.LPWStr)]string args,uint options,out uint processId);
}
[ComImport,Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Enumerator {}
[ComImport,Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface Devices {
 void EnumAudioEndpoints(int flow,uint mask,out IntPtr devices); void GetDefaultAudioEndpoint(int flow,int role,out Device device);
}
[ComImport,Guid("D666063F-1587-4E43-81F1-B948E807363F"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface Device {
 void Activate(ref Guid id,uint context,IntPtr parameters,[MarshalAs(UnmanagedType.IUnknown)]out object result);
}
[ComImport,Guid("5CDF2C82-841E-4546-9722-0CF74078229A"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface Volume {
 void RegisterControlChangeNotify(IntPtr p); void UnregisterControlChangeNotify(IntPtr p); void GetChannelCount(out uint n);
 void SetMasterVolumeLevel(float v,ref Guid g); void SetMasterVolumeLevelScalar(float v,ref Guid g);
 void GetMasterVolumeLevel(out float v); void GetMasterVolumeLevelScalar(out float v);
 void SetChannelVolumeLevel(uint c,float v,ref Guid g); void SetChannelVolumeLevelScalar(uint c,float v,ref Guid g);
 void GetChannelVolumeLevel(uint c,out float v); void GetChannelVolumeLevelScalar(uint c,out float v);
 void SetMute([MarshalAs(UnmanagedType.Bool)]bool mute,ref Guid g); void GetMute([MarshalAs(UnmanagedType.Bool)]out bool mute);
}
class Audio {
 static readonly JavaScriptSerializer Json=new JavaScriptSerializer {MaxJsonLength=1048576};
 static bool AppId(string id){return id!=null&&id.Length<300&&Regex.IsMatch(id,@"^[A-Za-z0-9._-]+![A-Za-z0-9._-]+$");}
 static object Apps(){object shell=null,folder=null,items=null;var apps=new List<object>();
  try {shell=Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));folder=((dynamic)shell).NameSpace("shell:AppsFolder");items=((dynamic)folder).Items();int count=Math.Min((int)((dynamic)items).Count,5000);
   for(int i=0;i<count;i++){object item=((dynamic)items).Item(i);try{string id=Convert.ToString(((dynamic)item).Path),name=Convert.ToString(((dynamic)item).Name);if(AppId(id))apps.Add(new {aumid=id,name=name});}finally{Marshal.ReleaseComObject(item);}}
   return new {apps=apps};
  }finally{if(items!=null)Marshal.ReleaseComObject(items);if(folder!=null)Marshal.ReleaseComObject(folder);if(shell!=null)Marshal.ReleaseComObject(shell);}
 }
 static object Execute(Dictionary<string,object> request) {
  var op=Convert.ToString(request["op"]);if(op=="apps")return Apps();
  if(op=="everything_status")return IndexedSearch.Status();
  if(op=="everything_search")return IndexedSearch.Search(request);
  if(op=="open_app"){string id=Convert.ToString(request["aumid"]);if(!AppId(id))throw new Exception("Invalid packaged application ID.");var manager=(Activation)new ActivationManager();try{uint pid;manager.ActivateApplication(id,"",0,out pid);return new {opened=true,processId=pid};}finally{Marshal.ReleaseComObject(manager);}}
  if(op!="get"&&op!="set")throw new Exception("Unknown audio action.");
  Devices devices=null;Device device=null;object endpoint=null;
  try {
   devices=(Devices)new Enumerator();devices.GetDefaultAudioEndpoint(0,1,out device);
   var iid=new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");device.Activate(ref iid,23,IntPtr.Zero,out endpoint);
   var volume=(Volume)endpoint;var context=Guid.Empty;
   if(op=="set") {
    if(request.ContainsKey("volume")){double v=Convert.ToDouble(request["volume"]);if(double.IsNaN(v)||double.IsInfinity(v)||v<0||v>100)throw new Exception("Volume must be 0 to 100.");volume.SetMasterVolumeLevelScalar((float)(v/100),ref context);}
    if(request.ContainsKey("muted")){if(!(request["muted"] is bool))throw new Exception("Mute must be true or false.");volume.SetMute((bool)request["muted"],ref context);}
   }
   float level;bool muted;volume.GetMasterVolumeLevelScalar(out level);volume.GetMute(out muted);
   return new {volume=Math.Round(level*100,1),muted=muted};
  } finally {if(endpoint!=null)Marshal.ReleaseComObject(endpoint);if(device!=null)Marshal.ReleaseComObject(device);if(devices!=null)Marshal.ReleaseComObject(devices);}
 }
 [STAThread] static void Main(){string line;while((line=Console.ReadLine())!=null){object id=null;try{if(line.Length>8192)throw new Exception("Desktop request too large.");var request=Json.Deserialize<Dictionary<string,object>>(line);id=request["id"];Console.WriteLine(Json.Serialize(new {id=id,data=Execute(request)}));}catch(Exception e){Console.WriteLine(Json.Serialize(new {id=id,error=e.Message}));}}}
}
