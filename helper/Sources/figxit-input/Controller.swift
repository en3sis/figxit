import Cocoa
import figxit_caret
import InputMethodKit

@objc(FigxitInputController)
final class FigxitInputController: IMKInputController {
    private(set) static weak var current: FigxitInputController?
    static var answered: TimeInterval = 0
    static var queued: Int?
    static var socketPath = NSHomeDirectory() + "/.local/state/figxit/helper.sock"
    private(set) static var helper: (fd: Int32, source: DispatchSourceRead, buffer: Data)?
    private(set) static var retry: Timer?

    private var bundle = ""

    override func activateServer(_ sender: Any!) {
        bundle = client()?.bundleIdentifier() ?? ""
        Self.current = self
        Self.connect()
    }

    override func deactivateServer(_ sender: Any!) {
        if Self.current === self { Self.current = nil }
    }

    override func inputControllerWillClose() {
        deactivateServer(nil)
    }

    private static func connect() {
        guard helper == nil else { return }
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let path = Array(socketPath.utf8)
        guard path.count < MemoryLayout.size(ofValue: address.sun_path) else { return }
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path) }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return }
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
        let connected = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        let hello = Array(#"{"cmd":"input"}"#.utf8) + [0x0A]
        guard connected == 0, fcntl(fd, F_SETFL, O_NONBLOCK) == 0, write(fd, hello, hello.count) == hello.count else {
            close(fd)
            return retryLater()
        }
        let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
        source.setEventHandler { receive() }
        source.setCancelHandler { close(fd) }
        helper = (fd, source, Data())
        source.resume()
    }

    private static func retryLater() {
        guard retry?.isValid != true else { return }
        retry = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { timer in
            guard helper == nil, let current = current, caretApps.contains(current.bundle) else { return timer.invalidate() }
            connect()
        }
    }

    private static func receive() {
        guard var connection = helper else { return }
        var chunk = [UInt8](repeating: 0, count: 4096)
        let count = read(connection.fd, &chunk, chunk.count)
        if count < 0, errno == EAGAIN || errno == EINTR { return }
        guard count > 0 else {
            connection.source.cancel()
            helper = nil
            return retryLater()
        }
        connection.buffer.append(contentsOf: chunk[0..<count])
        while let newline = connection.buffer.firstIndex(of: 0x0A) {
            let line = connection.buffer.subdata(in: connection.buffer.startIndex..<newline)
            connection.buffer.removeSubrange(connection.buffer.startIndex...newline)
            if let request = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
               request["cmd"] as? String == "caret", let id = request["id"] as? Int {
                current?.answer(id)
            }
        }
        helper?.buffer = connection.buffer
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
        guard let helper = Self.helper, let client = client() else { return }
        var rect = NSRect.zero
        _ = client.attributes(forCharacterIndex: 0, lineHeightRectangle: &rect)
        let reply: [String: Any] = [
            "cmd": "caret",
            "id": id,
            "bundle": bundle,
            "x": Double(rect.minX),
            "y": Double(rect.minY),
            "w": Double(rect.width),
            "h": Double(rect.height),
        ]
        guard rect.height > 0, JSONSerialization.isValidJSONObject(reply),
              var line = try? JSONSerialization.data(withJSONObject: reply)
        else { return }
        line.append(0x0A)
        line.withUnsafeBytes { _ = write(helper.fd, $0.baseAddress, $0.count) }
    }
}
