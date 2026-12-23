using System;
using System.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;

class Launcher {
 [StructLayout(LayoutKind.Sequential)] struct Security { public int size; public IntPtr descriptor; [MarshalAs(UnmanagedType.Bool)] public bool inherit; }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateFile(string name,uint access,uint share,ref Security security,uint disposition,uint flags,IntPtr template);
 [StructLayout(LayoutKind.Sequential)] struct Cap { public IntPtr Sid, Caps; public int Count, Reserved; }
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct Startup {
 public int cb; public string reserved,desktop,title; public int x,y,w,h,cx,cy,fill,flags; public short show,reserved2; public IntPtr reservedPtr,input,output,error;
 }
 [StructLayout(LayoutKind.Sequential)] struct Extended { public Startup start; public IntPtr list; }
 [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process,thread; public int pid,tid; }
 [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int CreateAppContainerProfile(string name,string display,string description,IntPtr caps,int count,out IntPtr sid);
 [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int DeleteAppContainerProfile(string name);
 [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int DeriveAppContainerSidFromAppContainerName(string name,out IntPtr sid);
 [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int GetAppContainerFolderPath(string sid,out IntPtr path);
 [DllImport("advapi32.dll")] static extern IntPtr FreeSid(IntPtr sid);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attr,IntPtr value,IntPtr size,IntPtr prev,IntPtr ret);
 [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string app,StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref Extended startup,out ProcessInfo info);
 [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint timeout);
 [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
 [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process,uint code);
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attrs,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int type,IntPtr data,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
 [StructLayout(LayoutKind.Sequential)] struct FileInfo {
  public uint attributes;
  public System.Runtime.InteropServices.ComTypes.FILETIME created,accessed,written;
  public uint volume,sizeHigh,sizeLow,links,indexHigh,indexLow;
 }
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(IntPtr handle,out FileInfo info);
 // Inheritable ACEs affect every name of an NTFS hard link. Refuse links before
 // granting access, including reparse points whose targets may leave the tree.
 static void ValidateTree(string folder) {
  if((File.GetAttributes(folder)&FileAttributes.ReparsePoint)!=0) throw new IOException("Eval isolation refuses reparse points.");
  foreach(string path in Directory.GetFileSystemEntries(folder)) {
   FileAttributes attrs=File.GetAttributes(path);
   if((attrs&FileAttributes.ReparsePoint)!=0) throw new IOException("Eval isolation refuses reparse points.");
   if((attrs&FileAttributes.Directory)!=0){ValidateTree(path);continue;}
   var sa=new Security {size=Marshal.SizeOf(typeof(Security)),inherit=false};
   IntPtr file=CreateFile(path,0x80,7,ref sa,3,0x80,IntPtr.Zero);
   Check(file!=new IntPtr(-1));
   try {FileInfo info;Check(GetFileInformationByHandle(file,out info));
    if(info.links!=1)throw new IOException("Eval isolation refuses multiply-linked files.");
   } finally {CloseHandle(file);}
  }
 }
 // A desktop AppContainer otherwise gets a writable AC/Temp outside the eval
 // workspace. Deny writes to this newly created disposable profile only.
 static void RestrictPackageAllows(FileSystemSecurity acl,SecurityIdentifier identity,bool directory) {
  // Package/capability deny ACEs do not provide the lowbox access check.
  // Replace their writable allow ACEs, preserving the ordinary user's rights
  // so the unrestricted supervisor can delete this disposable profile.
  acl.SetAccessRuleProtection(true,false);
  var inheritance=directory?InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit:InheritanceFlags.None;
  acl.AddAccessRule(new FileSystemAccessRule(WindowsIdentity.GetCurrent().User,FileSystemRights.FullControl,inheritance,PropagationFlags.None,AccessControlType.Allow));
  acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null),FileSystemRights.FullControl,inheritance,PropagationFlags.None,AccessControlType.Allow));
  foreach(FileSystemAccessRule rule in acl.GetAccessRules(true,false,typeof(SecurityIdentifier))) {
   string value=rule.IdentityReference.Value;
   if(value.StartsWith("S-1-15-2-") || value.StartsWith("S-1-15-3-"))acl.RemoveAccessRuleSpecific(rule);
  }
  acl.AddAccessRule(new FileSystemAccessRule(identity,FileSystemRights.ReadAndExecute|FileSystemRights.Synchronize,
   directory?InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit:InheritanceFlags.None,
   PropagationFlags.None,AccessControlType.Allow));
 }
 static void MakeProfileReadOnly(string folder,SecurityIdentifier identity) {
  if((File.GetAttributes(folder)&FileAttributes.ReparsePoint)!=0) throw new IOException("Unexpected profile reparse point.");
  foreach(string child in Directory.GetFileSystemEntries(folder)) {
   if((File.GetAttributes(child)&FileAttributes.Directory)!=0) MakeProfileReadOnly(child,identity);
   else {
    if((File.GetAttributes(child)&FileAttributes.ReparsePoint)!=0) throw new IOException("Unexpected profile reparse point.");
    var acl=File.GetAccessControl(child);RestrictPackageAllows(acl,identity,false);File.SetAccessControl(child,acl);
   }
  }
  var security=Directory.GetAccessControl(folder);RestrictPackageAllows(security,identity,true);Directory.SetAccessControl(folder,security);
 }
 static bool ValidName(string name) {Guid value;return name.Length==43 && name.StartsWith("NebulaEval.",StringComparison.OrdinalIgnoreCase) && Guid.TryParseExact(name.Substring(11),"N",out value);}
 static void Check(bool ok) { if(!ok) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()); }
 public static int Main(string[] args) {
  Console.OutputEncoding=new UTF8Encoding(false);
  if(args.Length==3 && args[0]=="--cleanup") {
   IntPtr cleanupSid=IntPtr.Zero;
   try {
    if(!ValidName(args[2])) throw new ArgumentException("Invalid disposable profile name.");
    int derive=DeriveAppContainerSidFromAppContainerName(args[2],out cleanupSid);
    if(derive!=0) Marshal.ThrowExceptionForHR(derive);
    if(Directory.Exists(args[1])) {
    var acl=Directory.GetAccessControl(args[1]);
    var identity=new SecurityIdentifier(cleanupSid);
    foreach(FileSystemAccessRule entry in acl.GetAccessRules(true,false,typeof(SecurityIdentifier)))
     if(entry.IdentityReference.Equals(identity)) acl.RemoveAccessRuleSpecific(entry);
    Directory.SetAccessControl(args[1],acl);
    }
    string staleLog=Path.Combine(args[1],".container-"+args[2]+".log");
    if(File.Exists(staleLog))File.Delete(staleLog);
    int deleted=DeleteAppContainerProfile(args[2]);
    if(deleted!=0 && deleted!=unchecked((int)0x80070002) && deleted!=unchecked((int)0x80070003)) Marshal.ThrowExceptionForHR(deleted);
    return 0;
   } catch(Exception error){Console.Error.WriteLine(error);return 125;}
   finally {if(cleanupSid!=IntPtr.Zero)FreeSid(cleanupSid);}
  }
  if(args.Length!=3 && args.Length!=4 && args.Length!=5) {Console.Error.WriteLine("folder executable command-line [timeout-ms [profile-name]]"); return 2;}
  string aclRoot=args[0];
  uint timeout=args.Length>=4?uint.Parse(args[3]):120000;
  string name=args.Length==5?args[4]:"NebulaEval."+Guid.NewGuid().ToString("N");
  if(!ValidName(name)) return 2;
  IntPtr sid=IntPtr.Zero,list=IntPtr.Zero,cap=IntPtr.Zero;
  ProcessInfo child=new ProcessInfo(); bool initialized=false; IntPtr job=IntPtr.Zero, output=IntPtr.Zero, handles=IntPtr.Zero;
  string log=Path.Combine(args[0],".container-"+name+".log");
  try {
   ValidateTree(args[0]);
   int hr=CreateAppContainerProfile(name,name,"Disposable Nebula evaluation",IntPtr.Zero,0,out sid);
   if(hr!=0) Marshal.ThrowExceptionForHR(hr);
   IntPtr profilePath=IntPtr.Zero;
   try {
    int located=GetAppContainerFolderPath(new SecurityIdentifier(sid).Value,out profilePath);
    if(located!=0)Marshal.ThrowExceptionForHR(located);
    Directory.CreateDirectory(Path.Combine(Marshal.PtrToStringUni(profilePath),"Temp"));
    MakeProfileReadOnly(Marshal.PtrToStringUni(profilePath),new SecurityIdentifier(sid));
   } finally {if(profilePath!=IntPtr.Zero)Marshal.FreeCoTaskMem(profilePath);}
   var security=Directory.GetAccessControl(aclRoot);
   var rule=new FileSystemAccessRule(new SecurityIdentifier(sid),FileSystemRights.Modify|FileSystemRights.Synchronize,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow);
   security.AddAccessRule(rule); Directory.SetAccessControl(aclRoot,security);
   try {
    IntPtr size=IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref size);
    list=Marshal.AllocHGlobal(size); Check(InitializeProcThreadAttributeList(list,2,0,ref size)); initialized=true;
    var capabilities=new Cap {Sid=sid}; cap=Marshal.AllocHGlobal(Marshal.SizeOf(capabilities)); Marshal.StructureToPtr(capabilities,cap,false);
    Check(UpdateProcThreadAttribute(list,0,new IntPtr(0x20009),cap,new IntPtr(Marshal.SizeOf(capabilities)),IntPtr.Zero,IntPtr.Zero));
    var sa=new Security {size=Marshal.SizeOf(typeof(Security)),inherit=true};
    output=CreateFile(log,0xC0000000,3,ref sa,1,0x80,IntPtr.Zero);Check(output!=new IntPtr(-1));
    handles=Marshal.AllocHGlobal(IntPtr.Size);Marshal.WriteIntPtr(handles,output);
    Check(UpdateProcThreadAttribute(list,0,new IntPtr(0x20002),handles,new IntPtr(IntPtr.Size),IntPtr.Zero,IntPtr.Zero));
    var startup=new Extended {start=new Startup {cb=Marshal.SizeOf(typeof(Extended)),flags=0x100,output=output,error=output},list=list};
    job=CreateJobObject(IntPtr.Zero,null); Check(job!=IntPtr.Zero);
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on the x64 helper. Kill every
    // descendant when the helper exits, including on timeout or cancellation.
    IntPtr limits=Marshal.AllocHGlobal(144);
    try {for(int i=0;i<144;i++)Marshal.WriteByte(limits,i,0);Marshal.WriteInt32(limits,16,0x2000);Check(SetInformationJobObject(job,9,limits,144));}finally{Marshal.FreeHGlobal(limits);}
    Check(CreateProcess(args[1],new StringBuilder(args[2]),IntPtr.Zero,IntPtr.Zero,true,0x80000|0x08000000|4,IntPtr.Zero,args[0],ref startup,out child));
    if(!AssignProcessToJobObject(job,child.process)){TerminateProcess(child.process,125);Check(false);}
    Check(ResumeThread(child.thread)!=0xffffffff);
    if(WaitForSingleObject(child.process,timeout)!=0) {TerminateProcess(child.process,124); return 124;}
    uint code; Check(GetExitCodeProcess(child.process,out code)); return (int)code;
   } finally { if(job!=IntPtr.Zero){CloseHandle(job);job=IntPtr.Zero;} security.RemoveAccessRuleSpecific(rule); Directory.SetAccessControl(aclRoot,security); }
  } catch(Exception error) {Console.Error.WriteLine(error.ToString()); return 125;}
  finally {
   if(job!=IntPtr.Zero)CloseHandle(job);
   if(output!=IntPtr.Zero && output!=new IntPtr(-1)){
    // Read the original handle; never reopen a child-controlled pathname.
    try {
     using(var stream=new FileStream(new Microsoft.Win32.SafeHandles.SafeFileHandle(output,false),FileAccess.Read)) {
      stream.Seek(0,SeekOrigin.Begin);
      using(var reader=new StreamReader(stream,Encoding.UTF8,true)) {
       char[] buffer=new char[65536];int count,total=0;
       while(total<1048576 && (count=reader.Read(buffer,0,Math.Min(buffer.Length,1048576-total)))>0){
        Console.Write(buffer,0,count);total+=count;
       }
      }
     }
    }catch(Exception error){Console.Error.WriteLine("Output capture failed: "+error.Message);}
    finally{CloseHandle(output);}
    try{File.Delete(log);}catch{}
   }
   if(handles!=IntPtr.Zero)Marshal.FreeHGlobal(handles);
   if(child.thread!=IntPtr.Zero)CloseHandle(child.thread); if(child.process!=IntPtr.Zero)CloseHandle(child.process);
   if(initialized)DeleteProcThreadAttributeList(list); if(list!=IntPtr.Zero)Marshal.FreeHGlobal(list); if(cap!=IntPtr.Zero)Marshal.FreeHGlobal(cap);
   if(sid!=IntPtr.Zero) {FreeSid(sid); DeleteAppContainerProfile(name);}
  }
 }
}
