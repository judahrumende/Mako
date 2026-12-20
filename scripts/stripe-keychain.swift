// Invoked only by the Stripe dashboard launcher. stdout is a private pipe to Node.
import Foundation
import Security

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

let live = ProcessInfo.processInfo.environment["ARCHIPELAGO_PAY_APPROVED_LIVE"] == "1"
let mode = live ? "live" : "test"
let item: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "Archipelago Stripe",
    kSecAttrAccount as String: mode
]
guard isatty(STDOUT_FILENO) == 0 else { fail("Use Start with Stripe.command.") }
var query = item
query[kSecReturnData as String] = true
var result: CFTypeRef?
let status = SecItemCopyMatching(query as CFDictionary, &result)
if status == errSecSuccess, let data = result as? Data {
    FileHandle.standardOutput.write(data)
} else if status == errSecItemNotFound {
    var buffer = [CChar](repeating: 0, count: 256)
    guard readpassphrase("Stripe \(mode) API key (hidden, saved in Keychain): ", &buffer, buffer.count, RPP_REQUIRE_TTY) != nil else { fail("Open the Stripe launcher in Terminal.") }
    let key = String(cString: buffer)
    guard key.range(of: "^([rs]k)_\(mode)_[a-zA-Z0-9]{16,}$", options: .regularExpression) != nil else {
        fail("Expected a Stripe \(mode) server key. Nothing saved.")
    }
    var record = item
    let data = Data(key.utf8)
    record[kSecValueData as String] = data
    guard SecItemAdd(record as CFDictionary, nil) == errSecSuccess else { fail("Could not save to Keychain.") }
    FileHandle.standardOutput.write(data)
} else { fail("Keychain access unavailable.") }
