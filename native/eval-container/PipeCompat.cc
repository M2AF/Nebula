// Compatibility adapter for Node/libuv <1.53 in a Windows AppContainer.
// Only libuv's generated uv pipe names move into the mandatory LOCAL namespace.
// This does not grant access, alter the token or broker any filesystem/network IO.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <string>
#include <cstring>

static decltype(&CreateNamedPipeA) pipeA = &CreateNamedPipeA;
static decltype(&CreateNamedPipeW) pipeW = &CreateNamedPipeW;
static decltype(&CreateFileA) fileA = &CreateFileA;
static decltype(&CreateFileW) fileW = &CreateFileW;

static std::string local(const char* name) {
  if (!name) return "";
  if (!_strnicmp(name, "\\\\?\\pipe\\uv\\", 12) || !_strnicmp(name, "\\\\.\\pipe\\uv\\", 12))
    return std::string(name, 9) + "LOCAL\\" + (name + 9);
  return name;
}
static std::wstring local(const wchar_t* name) {
  if (!name) return L"";
  if (!_wcsnicmp(name, L"\\\\?\\pipe\\uv\\", 12) || !_wcsnicmp(name, L"\\\\.\\pipe\\uv\\", 12))
    return std::wstring(name, 9) + L"LOCAL\\" + (name + 9);
  return name;
}
static HANDLE WINAPI makeA(LPCSTR name,DWORD a,DWORD b,DWORD c,DWORD d,DWORD e,DWORD f,LPSECURITY_ATTRIBUTES g) {
  const auto mapped=local(name);return pipeA(name?mapped.c_str():name,a,b,c,d,e,f,g);
}
static HANDLE WINAPI makeW(LPCWSTR name,DWORD a,DWORD b,DWORD c,DWORD d,DWORD e,DWORD f,LPSECURITY_ATTRIBUTES g) {
  const auto mapped=local(name);return pipeW(name?mapped.c_str():name,a,b,c,d,e,f,g);
}
static HANDLE WINAPI openA(LPCSTR name,DWORD a,DWORD b,LPSECURITY_ATTRIBUTES c,DWORD d,DWORD e,HANDLE f) {
  const auto mapped=local(name);return fileA(name?mapped.c_str():name,a,b,c,d,e,f);
}
static HANDLE WINAPI openW(LPCWSTR name,DWORD a,DWORD b,LPSECURITY_ATTRIBUTES c,DWORD d,DWORD e,HANDLE f) {
  const auto mapped=local(name);return fileW(name?mapped.c_str():name,a,b,c,d,e,f);
}
static bool install() {
  BYTE* base=reinterpret_cast<BYTE*>(GetModuleHandleW(nullptr));
  auto dos=reinterpret_cast<IMAGE_DOS_HEADER*>(base);
  if(dos->e_magic!=IMAGE_DOS_SIGNATURE)return false;
  auto nt=reinterpret_cast<IMAGE_NT_HEADERS*>(base+dos->e_lfanew);
  if(nt->Signature!=IMAGE_NT_SIGNATURE)return false;
  auto imports=nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT];
  if(!imports.VirtualAddress)return false;
  bool server=false,client=false;
  for(auto desc=reinterpret_cast<IMAGE_IMPORT_DESCRIPTOR*>(base+imports.VirtualAddress);desc->Name;desc++) {
    if(!desc->OriginalFirstThunk)continue;
    auto names=reinterpret_cast<IMAGE_THUNK_DATA*>(base+desc->OriginalFirstThunk);
    auto slots=reinterpret_cast<IMAGE_THUNK_DATA*>(base+desc->FirstThunk);
    for(;names->u1.AddressOfData;names++,slots++) {
      if(IMAGE_SNAP_BY_ORDINAL(names->u1.Ordinal))continue;
      const char* name=reinterpret_cast<IMAGE_IMPORT_BY_NAME*>(base+names->u1.AddressOfData)->Name;
      void* replacement=nullptr;
      if(!strcmp(name,"CreateNamedPipeA")){replacement=reinterpret_cast<void*>(&makeA);server=true;}
      if(!strcmp(name,"CreateNamedPipeW"))replacement=reinterpret_cast<void*>(&makeW);
      if(!strcmp(name,"CreateFileA")){replacement=reinterpret_cast<void*>(&openA);client=true;}
      if(!strcmp(name,"CreateFileW"))replacement=reinterpret_cast<void*>(&openW);
      if(!replacement)continue;
      DWORD previous;
      if(!VirtualProtect(&slots->u1.Function,sizeof(void*),PAGE_READWRITE,&previous))return false;
      InterlockedExchangePointer(reinterpret_cast<void* volatile*>(&slots->u1.Function),replacement);
      DWORD ignored;
      if(!VirtualProtect(&slots->u1.Function,sizeof(void*),previous,&ignored))return false;
    }
  }
  return server && client;
}
extern "C" __declspec(dllexport) int node_api_module_get_api_version_v1(){return 8;}
extern "C" __declspec(dllexport) void* napi_register_module_v1(void* env,void* exports) {
  HANDLE token=nullptr;DWORD inside=0,size=0;
  bool checked=OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token)!=0;
  if(checked){checked=GetTokenInformation(token,TokenIsAppContainer,&inside,sizeof(inside),&size)!=0;CloseHandle(token);}
  if(checked && !inside)return exports;
  if(!checked || !install()) {
    using Throw=int(__cdecl*)(void*,const char*,const char*);
    auto fail=reinterpret_cast<Throw>(GetProcAddress(GetModuleHandleW(nullptr),"napi_throw_error"));
    if(fail)fail(env,nullptr,"Cannot initialize the AppContainer LOCAL pipe compatibility adapter.");
    return nullptr;
  }
  return exports;
}
