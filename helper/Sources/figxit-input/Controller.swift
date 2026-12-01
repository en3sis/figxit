import Cocoa
import figxit_caret
import InputMethodKit

let request = Notification.Name("dev.figxit.caret.request")
let reply = Notification.Name("dev.figxit.caret.reply")

@objc(FigxitInputController)
final class FigxitInputController: IMKInputController {
    private(set) static weak var current: FigxitInputController?
    static var answered: TimeInterval = 0
    static var queued: Int?
    static var post: ([String: Any]) -> Void = { info in
        DistributedNotificationCenter.default().postNotificationName(reply, object: nil, userInfo: info, deliverImmediately: true)
    }

    private var bundle = ""

    override func activateServer(_ sender: Any!) {
        bundle = client()?.bundleIdentifier() ?? ""
        Self.current = self
    }

    override func deactivateServer(_ sender: Any!) {
        if Self.current === self { Self.current = nil }
    }

    override func inputControllerWillClose() {
        deactivateServer(nil)
    }

    func answer(_ id: Int) {
        guard Self.current === self, caretApps.contains(bundle) else { return }
        let wait = Self.answered + 0.05 - ProcessInfo.processInfo.systemUptime
        guard wait <= 0 else {
            if Self.queued == nil {
                DispatchQueue.main.asyncAfter(deadline: .now() + wait) {
                    guard let id = Self.queued else { return }
                    Self.queued = nil
                    Self.current?.answer(id)
                }
            }
            Self.queued = id
            return
        }
        Self.answered = ProcessInfo.processInfo.systemUptime
        guard let client = client() else { return }
        var rect = NSRect.zero
        _ = client.attributes(forCharacterIndex: 0, lineHeightRectangle: &rect)
        guard rect.height > 0 else { return }
        Self.post([
            "id": id,
            "bundle": bundle,
            "x": Double(rect.minX),
            "y": Double(rect.minY),
            "w": Double(rect.width),
            "h": Double(rect.height),
        ])
    }
}
