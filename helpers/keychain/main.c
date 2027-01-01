// The guardrail anchor in the Keychain of macOS (L03 §5.14), as an addon of main. It knows one kind
// of item, `dev.koda.guardrail-anchor.<instance>`, and can read, write and remove it.
//
// The list of an item names the programs that may read it, and here that is only the one that made
// it. Another program can still delete the item and make its own. So an item that more programs may
// read, or any program, is not from here: it is never read, and a write replaces it.
//
// Everything runs on the thread of the caller, because the switch that keeps macOS from asking the
// person is one for the whole process, and `safeStorage` has its own questions on that thread.
#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#include <node_api.h>
#include <stdbool.h>
#include <string.h>

#define PREFIX "dev.koda.guardrail-anchor."
#define ID_MAX 64
#define VALUE_MAX 4096
// No code of the system: the item is there and another program made it.
#define FOREIGN ((OSStatus)-1)

static void let_go(CFTypeRef thing) {
  if (thing) CFRelease(thing);
}

static CFStringRef text(const char *value) {
  return CFStringCreateWithCString(NULL, value, kCFStringEncodingASCII);
}

static CFMutableDictionaryRef item_of(CFStringRef service) {
  CFMutableDictionaryRef query = CFDictionaryCreateMutable(
      NULL, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
  if (!query) return NULL;
  CFDictionarySetValue(query, kSecClass, kSecClassGenericPassword);
  CFDictionarySetValue(query, kSecAttrService, service);
  CFDictionarySetValue(query, kSecAttrAccount, CFSTR("Koda"));
  return query;
}

// The item without its value, which asks nobody for a permission.
static OSStatus find(CFStringRef service, SecKeychainItemRef *item) {
  CFMutableDictionaryRef query = item_of(service);
  if (!query) return errSecAllocate;
  CFDictionarySetValue(query, kSecMatchLimit, kSecMatchLimitOne);
  CFDictionarySetValue(query, kSecReturnRef, kCFBooleanTrue);
  CFTypeRef found = NULL;
  OSStatus status = SecItemCopyMatching(query, &found);
  CFRelease(query);
  if (status != errSecSuccess) return status;
  if (!found || CFGetTypeID(found) != SecKeychainItemGetTypeID()) {
    let_go(found);
    return FOREIGN;
  }
  *item = (SecKeychainItemRef)(uintptr_t)found;
  return errSecSuccess;
}

// Exactly one program may read the value. No list at all stands for every program.
static OSStatus own(SecKeychainItemRef item) {
  SecAccessRef access = NULL;
  OSStatus status = SecKeychainItemCopyAccess(item, &access);
  if (status != errSecSuccess) return status;
  CFArrayRef lists = SecAccessCopyMatchingACLList(access, kSecACLAuthorizationDecrypt);
  CFRelease(access);
  const CFIndex count = lists ? CFArrayGetCount(lists) : 0;
  status = count > 0 ? errSecSuccess : FOREIGN;
  for (CFIndex at = 0; at < count && status == errSecSuccess; at++) {
    SecACLRef list = (SecACLRef)(uintptr_t)CFArrayGetValueAtIndex(lists, at);
    CFArrayRef programs = NULL;
    CFStringRef words = NULL;
    SecKeychainPromptSelector when = 0;
    status = SecACLCopyContents(list, &programs, &words, &when);
    if (status == errSecSuccess && (!programs || CFArrayGetCount(programs) != 1)) status = FOREIGN;
    let_go(programs);
    let_go(words);
  }
  let_go(lists);
  return status;
}

static OSStatus read_item(CFStringRef service, char *value, size_t *length) {
  SecKeychainItemRef item = NULL;
  OSStatus status = find(service, &item);
  if (status != errSecSuccess) return status;
  status = own(item);
  UInt32 size = 0;
  void *data = NULL;
  if (status == errSecSuccess)
    status = SecKeychainItemCopyContent(item, NULL, NULL, &size, &data);
  if (status == errSecSuccess) {
    if (size > VALUE_MAX) {
      status = FOREIGN;
    } else {
      memcpy(value, data, size);
      *length = size;
    }
    SecKeychainItemFreeContent(NULL, data);
  }
  CFRelease(item);
  return status;
}

// A list that names no program names the one that makes the item.
static OSStatus add(CFStringRef service, const char *value, size_t length) {
  SecAccessRef access = NULL;
  OSStatus status = SecAccessCreate(CFSTR("Koda"), NULL, &access);
  if (status != errSecSuccess) return status;
  CFMutableDictionaryRef item = item_of(service);
  CFDataRef data = CFDataCreate(NULL, (const UInt8 *)value, (CFIndex)length);
  if (item && data) {
    CFDictionarySetValue(item, kSecAttrLabel, CFSTR("Koda permissions"));
    CFDictionarySetValue(item, kSecAttrAccess, access);
    CFDictionarySetValue(item, kSecValueData, data);
    status = SecItemAdd(item, NULL);
  } else {
    status = errSecAllocate;
  }
  let_go(data);
  let_go(item);
  CFRelease(access);
  return status;
}

static bool is_open(void) {
  SecKeychainStatus state = 0;
  return SecKeychainGetStatus(NULL, &state) == errSecSuccess && (state & kSecUnlockStateStatus);
}

// The system lets every program change a value, also one that it may not read.
static OSStatus readable(SecKeychainItemRef item) {
  UInt32 size = 0;
  void *data = NULL;
  const OSStatus status = SecKeychainItemCopyContent(item, NULL, NULL, &size, &data);
  if (status == errSecSuccess) SecKeychainItemFreeContent(NULL, data);
  return status;
}

static OSStatus write_item(CFStringRef service, const char *value, size_t length) {
  SecKeychainItemRef item = NULL;
  OSStatus status = find(service, &item);
  if (status == errSecItemNotFound) return add(service, value, length);
  if (status != errSecSuccess) return status;
  status = own(item);
  if (status == errSecSuccess) status = readable(item);
  if (status == errSecSuccess)
    status = SecKeychainItemModifyContent(item, NULL, (UInt32)length, value);
  // Not allowed here, as after an update with another signature. A closed keychain says the same,
  // and nothing could be made in it, so the item stays then.
  if (status != errSecSuccess && is_open()) {
    status = SecKeychainItemDelete(item);
    if (status == errSecSuccess) status = add(service, value, length);
  }
  CFRelease(item);
  return status;
}

static OSStatus remove_item(CFStringRef service) {
  SecKeychainItemRef item = NULL;
  OSStatus status = find(service, &item);
  if (status == errSecItemNotFound) return errSecSuccess;
  if (status != errSecSuccess) return status;
  status = SecKeychainItemDelete(item);
  CFRelease(item);
  return status;
}

static napi_value refuse(napi_env env, const char *code, const char *words) {
  bool pending = false;
  if (napi_is_exception_pending(env, &pending) == napi_ok && !pending)
    napi_throw_error(env, code, words);
  return NULL;
}

// The name of the item, from the first argument. The second one is the value, when it is asked for.
static CFStringRef arguments(napi_env env, napi_callback_info info, char *value, size_t *length) {
  napi_value given[2];
  size_t count = 2;
  char id[ID_MAX + 2];
  size_t size = 0;
  const size_t wanted = value ? 2 : 1;
  if (napi_get_cb_info(env, info, &count, given, NULL, NULL) != napi_ok || count < wanted ||
      napi_get_value_string_utf8(env, given[0], id, sizeof id, &size) != napi_ok || size == 0 ||
      size > ID_MAX) {
    refuse(env, "argument", "no instance");
    return NULL;
  }
  for (size_t at = 0; at < size; at++) {
    const char c = id[at];
    if ((c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '-')
      continue;
    refuse(env, "argument", "no instance");
    return NULL;
  }
  if (value && (napi_get_value_string_utf8(env, given[1], value, VALUE_MAX + 2, length) != napi_ok ||
                *length == 0 || *length > VALUE_MAX)) {
    refuse(env, "argument", "no value");
    return NULL;
  }
  char name[sizeof PREFIX + ID_MAX];
  memcpy(name, PREFIX, sizeof PREFIX - 1);
  memcpy(name + sizeof PREFIX - 1, id, size + 1);
  CFStringRef service = text(name);
  if (!service) refuse(env, "memory", "no memory");
  return service;
}

static napi_value failed(napi_env env, OSStatus status) {
  if (status == FOREIGN) return refuse(env, "foreign", "another program made the item");
  char code[16];
  unsigned int number = (unsigned int)(status < 0 ? -(long)status : (long)status);
  size_t at = sizeof code - 1;
  code[at] = '\0';
  do {
    code[--at] = (char)('0' + number % 10);
    number /= 10;
  } while (number > 0);
  if (status < 0) code[--at] = '-';
  return refuse(env, code + at, "the keychain did not do it");
}

typedef struct {
  Boolean before;
} Quiet;

// Nobody is asked for a permission or for a password: the Core has its own screen for that (L03).
static Quiet quiet(void) {
  Quiet state = {true};
  if (SecKeychainGetUserInteractionAllowed(&state.before) != errSecSuccess) state.before = true;
  SecKeychainSetUserInteractionAllowed(false);
  return state;
}

static void again(Quiet state) { SecKeychainSetUserInteractionAllowed(state.before); }

static napi_value do_read(napi_env env, napi_callback_info info) {
  CFStringRef service = arguments(env, info, NULL, NULL);
  if (!service) return NULL;
  char value[VALUE_MAX];
  size_t length = 0;
  const Quiet state = quiet();
  const OSStatus status = read_item(service, value, &length);
  again(state);
  CFRelease(service);
  napi_value answer = NULL;
  if (status == errSecItemNotFound) {
    napi_get_null(env, &answer);
    return answer;
  }
  if (status != errSecSuccess) return failed(env, status);
  if (napi_create_string_utf8(env, value, length, &answer) != napi_ok)
    return refuse(env, "memory", "no memory");
  return answer;
}

static napi_value do_write(napi_env env, napi_callback_info info) {
  char value[VALUE_MAX + 2];
  size_t length = 0;
  CFStringRef service = arguments(env, info, value, &length);
  if (!service) return NULL;
  const Quiet state = quiet();
  const OSStatus status = write_item(service, value, length);
  again(state);
  CFRelease(service);
  return status == errSecSuccess ? NULL : failed(env, status);
}

static napi_value do_remove(napi_env env, napi_callback_info info) {
  CFStringRef service = arguments(env, info, NULL, NULL);
  if (!service) return NULL;
  const Quiet state = quiet();
  const OSStatus status = remove_item(service);
  again(state);
  CFRelease(service);
  return status == errSecSuccess ? NULL : failed(env, status);
}

NAPI_MODULE_INIT() {
  const napi_property_descriptor calls[] = {
      {"read", NULL, do_read, NULL, NULL, NULL, napi_enumerable, NULL},
      {"write", NULL, do_write, NULL, NULL, NULL, napi_enumerable, NULL},
      {"remove", NULL, do_remove, NULL, NULL, NULL, napi_enumerable, NULL},
  };
  if (napi_define_properties(env, exports, sizeof calls / sizeof calls[0], calls) != napi_ok)
    return refuse(env, "memory", "no memory");
  return exports;
}
