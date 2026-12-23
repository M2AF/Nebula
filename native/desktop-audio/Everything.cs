using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
class IndexedSearch {
 [DllImport("Everything64.dll")] static extern uint Everything_GetMajorVersion();
 [DllImport("Everything64.dll")] static extern void Everything_Reset();
 [DllImport("Everything64.dll",CharSet=CharSet.Unicode)] static extern void Everything_SetSearchW(string query);
 [DllImport("Everything64.dll")] static extern void Everything_SetMax(uint max);
 [DllImport("Everything64.dll")] static extern void Everything_SetRequestFlags(uint flags);
 [DllImport("Everything64.dll")] static extern bool Everything_QueryW(bool wait);
 [DllImport("Everything64.dll")] static extern uint Everything_GetLastError();
 [DllImport("Everything64.dll")] static extern uint Everything_GetNumResults();
 [DllImport("Everything64.dll")] static extern uint Everything_GetTotResults();
 [DllImport("Everything64.dll")] static extern bool Everything_IsFolderResult(uint index);
 [DllImport("Everything64.dll",CharSet=CharSet.Unicode)] static extern uint Everything_GetResultFullPathNameW(uint index,StringBuilder path,uint max);
 public static object Status(){return new {available=Everything_GetMajorVersion()>0,source="Everything",detail="Everything must be running with an indexed database. The Lite edition cannot provide SDK search."};}
 public static object Search(Dictionary<string,object> request){
  string query=Convert.ToString(request["query"]),kind=Convert.ToString(request["kind"]);int limit=Convert.ToInt32(request["limit"]);
  if(query.Length<2||query.Length>300||query.IndexOfAny(new char[]{'"','<','>','|','!','*','?'})>=0||limit<1||limit>100)throw new Exception("Invalid indexed search request.");
  foreach(char c in query)if(char.IsControl(c))throw new Exception("Invalid indexed query.");
  if(kind!="any"&&kind!="file"&&kind!="folder"&&kind!="app")throw new Exception("Invalid search kind.");
  if(Everything_GetMajorVersion()==0)return new {available=false,detail="Everything is not running. Open the normal edition of Everything, let its index load, then retry."};
  Everything_Reset();Everything_SetMax((uint)limit);Everything_SetRequestFlags(3);
  Everything_SetSearchW((kind=="folder"?"folder: ":kind=="file"?"file: ":kind=="app"?"file: ext:exe;lnk ":"")+"\""+query+"\"");
  if(!Everything_QueryW(true))throw new Exception("Everything query failed (SDK error "+Everything_GetLastError()+").");
  var results=new List<object>();for(uint i=0;i<Everything_GetNumResults();i++){var path=new StringBuilder(32768);Everything_GetResultFullPathNameW(i,path,32768);results.Add(new {path=path.ToString(),kind=Everything_IsFolderResult(i)?"folder":"file"});}
  return new {available=true,total=Everything_GetTotResults(),results=results};
 }
}
