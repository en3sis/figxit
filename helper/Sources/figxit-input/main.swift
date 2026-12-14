import Cocoa
import InputMethodKit

let name = Bundle.main.infoDictionary?["InputMethodConnectionName"] as? String
let server = IMKServer(name: name, bundleIdentifier: Bundle.main.bundleIdentifier)
NSApplication.shared.run()
