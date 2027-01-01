/* C can call COM through tables of functions. `COBJMACROS` gives them names. */
#define COBJMACROS
#include "detach.h"

#include <oleauto.h>
#include <wbemidl.h>

static const CLSID LOCATOR = {0x4590f811, 0x1d3a, 0x11d0, {0x89, 0x1f, 0x00, 0xaa, 0x00, 0x4b, 0x2e, 0x24}};
static const IID LOCATOR_IID = {0xdc12a687, 0x737f, 0x11cf, {0x88, 0x4d, 0x00, 0xaa, 0x00, 0x4b, 0x2e, 0x24}};

static bool number_of(IWbemClassObject *object, const wchar_t *name, long *out) {
  VARIANT value;
  VariantInit(&value);
  bool good = SUCCEEDED(IWbemClassObject_Get(object, name, 0, &value, NULL, NULL)) && V_VT(&value) == VT_I4;
  if (good) *out = V_I4(&value);
  (void)VariantClear(&value);
  return good;
}

static bool put_line(IWbemClassObject *input, const wchar_t *line) {
  VARIANT value;
  VariantInit(&value);
  V_VT(&value) = VT_BSTR;
  V_BSTR(&value) = SysAllocString(line);
  bool good = V_BSTR(&value) != NULL && SUCCEEDED(IWbemClassObject_Put(input, L"CommandLine", 0, &value, 0));
  (void)VariantClear(&value);
  return good;
}

static bool create(IWbemServices *wmi, const wchar_t *line, DWORD *pid) {
  BSTR class_name = SysAllocString(L"Win32_Process");
  BSTR method = SysAllocString(L"Create");
  IWbemClassObject *process = NULL;
  IWbemClassObject *shape = NULL;
  IWbemClassObject *input = NULL;
  IWbemClassObject *output = NULL;
  long result = -1;
  long id = 0;
  bool good = SUCCEEDED(IWbemServices_GetObject(wmi, class_name, 0, NULL, &process, NULL)) &&
              SUCCEEDED(IWbemClassObject_GetMethod(process, method, 0, &shape, NULL)) &&
              SUCCEEDED(IWbemClassObject_SpawnInstance(shape, 0, &input)) && put_line(input, line) &&
              SUCCEEDED(IWbemServices_ExecMethod(wmi, class_name, method, 0, NULL, input, &output, NULL)) &&
              number_of(output, L"ReturnValue", &result) && result == 0 &&
              number_of(output, L"ProcessId", &id) && id > 0;
  if (good) *pid = (DWORD)id;
  if (output != NULL) (void)IWbemClassObject_Release(output);
  if (input != NULL) (void)IWbemClassObject_Release(input);
  if (shape != NULL) (void)IWbemClassObject_Release(shape);
  if (process != NULL) (void)IWbemClassObject_Release(process);
  SysFreeString(class_name);
  SysFreeString(method);
  return good;
}

bool wmi_start(const wchar_t *line, DWORD *pid) {
  IWbemLocator *locator = NULL;
  IWbemServices *wmi = NULL;
  bool good = false;
  if (FAILED(CoInitializeEx(NULL, COINIT_MULTITHREADED))) return false;
  BSTR place = SysAllocString(L"ROOT\\CIMV2");
  if (SUCCEEDED(CoInitializeSecurity(NULL, -1, NULL, NULL, RPC_C_AUTHN_LEVEL_DEFAULT, RPC_C_IMP_LEVEL_IMPERSONATE,
                                     NULL, EOAC_NONE, NULL)) &&
      SUCCEEDED(CoCreateInstance(&LOCATOR, NULL, CLSCTX_INPROC_SERVER, &LOCATOR_IID, (void **)&locator)) &&
      SUCCEEDED(IWbemLocator_ConnectServer(locator, place, NULL, NULL, NULL, WBEM_FLAG_CONNECT_USE_MAX_WAIT, NULL,
                                           NULL, &wmi)) &&
      SUCCEEDED(CoSetProxyBlanket((IUnknown *)wmi, RPC_C_AUTHN_WINNT, RPC_C_AUTHZ_NONE, NULL, RPC_C_AUTHN_LEVEL_CALL,
                                  RPC_C_IMP_LEVEL_IMPERSONATE, NULL, EOAC_NONE)))
    good = create(wmi, line, pid);
  SysFreeString(place);
  if (wmi != NULL) (void)IWbemServices_Release(wmi);
  if (locator != NULL) (void)IWbemLocator_Release(locator);
  CoUninitialize();
  return good;
}
