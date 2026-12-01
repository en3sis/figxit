import Cocoa
import InputMethodKit

let name = Bundle.main.infoDictionary?["InputMethodConnectionName"] as? String
let server = IMKServer(name: name, bundleIdentifier: Bundle.main.bundleIdentifier)
let observer = DistributedNotificationCenter.default().addObserver(forName: request, object: nil, queue: .main) { note in
    if let id = note.userInfo?["id"] as? Int { FigxitInputController.current?.answer(id) }
}
NSApplication.shared.run()
