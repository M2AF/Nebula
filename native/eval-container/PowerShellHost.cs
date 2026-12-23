// Standalone, non-interactive PowerShell host for disposable AppContainer evals.
// Set UTF-8 in trusted host code before constrained-language scripts run.
using System;
using System.Text;
using System.Management.Automation;
using System.Management.Automation.Runspaces;
using System.Management.Automation.Host;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Globalization;
using System.Security;

class EvalHostUI:PSHostUserInterface {
 static Exception Interactive(){return new InvalidOperationException("Interactive input is unavailable in eval commands.");}
 public override PSHostRawUserInterface RawUI {get{return null;}}
 public override string ReadLine(){throw Interactive();}
 public override SecureString ReadLineAsSecureString(){throw Interactive();}
 public override void Write(string value){Console.Write(value);}
 public override void Write(ConsoleColor foreground,ConsoleColor background,string value){Console.Write(value);}
 public override void WriteLine(string value){Console.WriteLine(value);}
 public override void WriteErrorLine(string value){Console.Error.WriteLine(value);}
 public override void WriteDebugLine(string value){Console.Error.WriteLine(value);}
 public override void WriteVerboseLine(string value){Console.Error.WriteLine(value);}
 public override void WriteWarningLine(string value){Console.Error.WriteLine(value);}
 public override void WriteProgress(long source,ProgressRecord record){}
 public override Dictionary<string,PSObject> Prompt(string caption,string message,Collection<FieldDescription> fields){throw Interactive();}
 public override PSCredential PromptForCredential(string caption,string message,string user,string target){throw Interactive();}
 public override PSCredential PromptForCredential(string caption,string message,string user,string target,PSCredentialTypes types,PSCredentialUIOptions options){throw Interactive();}
 public override int PromptForChoice(string caption,string message,Collection<ChoiceDescription> choices,int choice){throw Interactive();}
}
class EvalHost:PSHost {
 readonly Guid id=Guid.NewGuid();
 readonly EvalHostUI ui=new EvalHostUI();
 public int? ExitCode;
 public override Guid InstanceId {get{return id;}}
 public override string Name {get{return "Nebula isolated eval";}}
 public override Version Version {get{return new Version(1,0);}}
 public override PSHostUserInterface UI {get{return ui;}}
 public override CultureInfo CurrentCulture {get{return CultureInfo.CurrentCulture;}}
 public override CultureInfo CurrentUICulture {get{return CultureInfo.CurrentUICulture;}}
 public override void SetShouldExit(int code){ExitCode=code;}
 public override void EnterNestedPrompt(){throw new InvalidOperationException("Nested prompts are unavailable.");}
 public override void ExitNestedPrompt(){throw new InvalidOperationException("Nested prompts are unavailable.");}
 public override void NotifyBeginApplication(){}
 public override void NotifyEndApplication(){}
}

class EvalPowerShell {
 public static int Main(string[] args) {
  if(args.Length!=1)return 2;
  Console.OutputEncoding=new UTF8Encoding(false);
  Console.InputEncoding=new UTF8Encoding(false);
  try {
   var state=InitialSessionState.CreateDefault();
   state.LanguageMode=PSLanguageMode.ConstrainedLanguage;
   var host=new EvalHost();
   using(var runspace=RunspaceFactory.CreateRunspace(host,state)) {
    runspace.Open();
    runspace.SessionStateProxy.SetVariable("OutputEncoding",new UTF8Encoding(false));
    using(var shell=PowerShell.Create()) {
     shell.Runspace=runspace;
     string source=Encoding.Unicode.GetString(Convert.FromBase64String(args[0]));
     // Formatting occurs inside PowerShell; the host writes the resulting text
     // with UTF-8 without asking the script to change a .NET property.
     shell.AddScript(source).AddCommand("Out-String").AddParameter("Stream").AddParameter("Width",120);
     foreach(var item in shell.Invoke())Console.WriteLine(item.ToString());
     foreach(var error in shell.Streams.Error)Console.Error.WriteLine(error.ToString());
     if(host.ExitCode.HasValue)return host.ExitCode.Value;
     if(shell.HadErrors)return 1;
     object last=runspace.SessionStateProxy.GetVariable("LASTEXITCODE");
     return last is int?(int)last:0;
    }
   }
  }catch(Exception error){Console.Error.WriteLine(error.ToString());return 1;}
 }
}
