import InputMethodKit
import XCTest
@testable import figxit_input

final class FakeClient: NSObject, IMKTextInput {
    let bundle: String
    let rect: NSRect
    var calls: [TimeInterval] = []

    init(_ bundle: String, x: CGFloat = 400) {
        self.bundle = bundle
        rect = NSRect(x: x, y: 500, width: 1, height: 17)
    }

    @objc func xpcConnection() -> AnyObject? { nil }

    func attributes(forCharacterIndex index: Int, lineHeightRectangle lineRect: UnsafeMutablePointer<NSRect>!) -> [AnyHashable: Any]! {
        calls.append(ProcessInfo.processInfo.systemUptime)
        lineRect?.pointee = rect
        return [:]
    }

    func bundleIdentifier() -> String! { bundle }
    func insertText(_ string: Any!, replacementRange: NSRange) {}
    func setMarkedText(_ string: Any!, selectionRange: NSRange, replacementRange: NSRange) {}
    func selectedRange() -> NSRange { NSRange(location: 0, length: 0) }
    func markedRange() -> NSRange { NSRange(location: NSNotFound, length: 0) }
    func attributedSubstring(from range: NSRange) -> NSAttributedString! { NSAttributedString() }
    func length() -> Int { 0 }
    func characterIndex(for point: NSPoint, tracking mappingMode: IMKLocationToOffsetMappingMode, inMarkedRange: UnsafeMutablePointer<ObjCBool>!) -> Int { NSNotFound }
    func validAttributesForMarkedText() -> [Any]! { [] }
    func overrideKeyboard(withKeyboardNamed keyboardUniqueName: String!) {}
    func selectMode(_ modeIdentifier: String!) {}
    func supportsUnicode() -> Bool { true }
    func windowLevel() -> CGWindowLevel { 0 }
    func supportsProperty(_ property: TSMDocumentPropertyTag) -> Bool { false }
    func uniqueClientIdentifierString() -> String! { bundle }
    func string(from range: NSRange, actualRange: NSRangePointer!) -> String! { "" }
    func firstRect(forCharacterRange aRange: NSRange, actualRange: NSRangePointer!) -> NSRect { rect }
}

private let observer = NSObject()

func distributedCalls(_ body: () -> Void) -> [String] {
    var calls: [String] = []
    let post: @convention(block) (AnyObject, NSString, AnyObject?, NSDictionary?, UInt) -> Void = { _, name, _, _, _ in calls.append("post \(name)") }
    let observe: @convention(block) (AnyObject, AnyObject, Selector, NSString?, AnyObject?, UInt) -> Void = { _, _, _, name, _, _ in calls.append("observe \(name ?? "")") }
    let block: @convention(block) (AnyObject, NSString?, AnyObject?, OperationQueue?, AnyObject) -> AnyObject = { _, name, _, _, _ in
        calls.append("observe \(name ?? "")")
        return observer
    }
    let replacements: [(String, Any)] = [
        ("postNotificationName:object:userInfo:options:", post),
        ("addObserver:selector:name:object:", observe),
        ("addObserver:selector:name:object:suspensionBehavior:", observe),
        ("addObserverForName:object:queue:usingBlock:", block),
    ]
    let methods = replacements.map { class_getInstanceMethod(DistributedNotificationCenter.self, NSSelectorFromString($0.0))! }
    let originals = zip(methods, replacements).map { method_setImplementation($0, imp_implementationWithBlock($1.1)) }
    defer { zip(methods, originals).forEach { method_setImplementation($0, $1) } }
    body()
    return calls
}

final class InputControllerTests: XCTestCase {
    private static var clients: [ObjectIdentifier: FakeClient] = [:]
    private var folder = ""
    private var helper: Int32 = -1
    private var connections: [Int32] = []
    private var streams: [Int32: Data] = [:]
    private var controllers: [FigxitInputController] = []

    override class func setUp() {
        super.setUp()
        signal(SIGPIPE, SIG_IGN)
        let client: @convention(block) (AnyObject) -> AnyObject? = { clients[ObjectIdentifier($0)] }
        method_setImplementation(class_getInstanceMethod(IMKInputController.self, #selector(IMKInputController.client))!, imp_implementationWithBlock(client))
    }

    override func setUp() {
        super.setUp()
        FigxitInputController.answered = 0
        FigxitInputController.queued = nil
        var template = Array("/tmp/fx-XXXXXX".utf8CString)
        folder = String(cString: mkdtemp(&template))
        FigxitInputController.socketPath = folder + "/helper.sock"
        startHelper()
    }

    override func tearDown() {
        controllers.forEach { $0.deactivateServer(nil) }
        hangUp()
        close(helper)
        wait { FigxitInputController.helper == nil && FigxitInputController.retry?.isValid != true }
        try? FileManager.default.removeItem(atPath: folder)
        super.tearDown()
    }

    private func startHelper() {
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: FigxitInputController.socketPath.utf8) }
        helper = socket(AF_UNIX, SOCK_STREAM, 0)
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(helper, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        XCTAssertEqual(bound, 0)
        XCTAssertEqual(listen(helper, 8), 0)
        _ = fcntl(helper, F_SETFL, O_NONBLOCK)
    }

    private func stopHelper() {
        hangUp()
        close(helper)
        helper = -1
        unlink(FigxitInputController.socketPath)
    }

    private func wait(_ done: () -> Bool) {
        let deadline = Date().addingTimeInterval(2)
        while !done(), Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
    }

    private var lines: [[String: Any]] {
        var fd = accept(helper, nil, nil)
        while fd >= 0 {
            _ = fcntl(fd, F_SETFL, O_NONBLOCK)
            connections.append(fd)
            fd = accept(helper, nil, nil)
        }
        var chunk = [UInt8](repeating: 0, count: 4096)
        for fd in connections {
            var count = read(fd, &chunk, chunk.count)
            while count > 0 {
                streams[fd, default: Data()].append(contentsOf: chunk[0..<count])
                count = read(fd, &chunk, chunk.count)
            }
        }
        return connections.flatMap { streams[$0, default: Data()].split(separator: 0x0A) }.compactMap { try? JSONSerialization.jsonObject(with: Data($0)) as? [String: Any] }
    }

    private var posted: [[String: Any]] {
        lines.filter { $0["cmd"] as? String == "caret" }
    }

    private func send(_ line: String) {
        _ = lines
        let bytes = Array((line + "\n").utf8)
        XCTAssertEqual(connections.last.map { write($0, bytes, bytes.count) }, bytes.count)
    }

    private func hangUp() {
        connections.forEach { close($0) }
        connections = []
        streams = [:]
    }

    private func controller(_ client: FakeClient) -> FigxitInputController {
        let controller = FigxitInputController(server: nil, delegate: nil, client: client)!
        Self.clients[ObjectIdentifier(controller)] = client
        controllers.append(controller)
        return controller
    }

    private func request(_ id: Int, _ controllers: [FigxitInputController]) {
        for controller in controllers { controller.answer(id) }
    }

    func testOnlyTheControllerIMKActivatedLastAsksItsClient() {
        let first = FakeClient("dev.zed.Zed", x: 400)
        let second = FakeClient("dev.zed.Zed", x: 1200)
        let controllers = [controller(first), controller(second)]
        controllers[0].activateServer(first)
        controllers[1].activateServer(second)
        request(1, controllers)
        XCTAssertEqual(first.calls.count, 0)
        XCTAssertEqual(second.calls.count, 1)
        XCTAssertEqual(posted.count, 1)
        XCTAssertEqual(posted.first?["x"] as? Double, 1200)
        XCTAssertEqual(posted.first?["bundle"] as? String, "dev.zed.Zed")
        controllers[1].deactivateServer(second)
        request(2, controllers)
        XCTAssertEqual(first.calls.count, 0)
        XCTAssertEqual(second.calls.count, 1)
    }

    func testAControllerWhoseSessionClosedDoesNotAskItsClient() {
        let zed = FakeClient("dev.zed.Zed")
        let closed = controller(zed)
        closed.activateServer(zed)
        closed.inputControllerWillClose()
        request(1, [closed])
        XCTAssertEqual(zed.calls.count, 0)
        XCTAssertTrue(posted.isEmpty)
    }

    func testZedAndHerdrAreAskedAndAnotherAppIsNot() {
        let safari = FakeClient("com.apple.Safari")
        let active = controller(safari)
        active.activateServer(safari)
        request(1, [active])
        XCTAssertEqual(safari.calls.count, 0)
        XCTAssertTrue(posted.isEmpty)
        for bundle in ["dev.zed.Zed", "dev.zed.Zed-Preview", "dev.herdr.app"] {
            FigxitInputController.answered = 0
            let app = FakeClient(bundle)
            let asked = controller(app)
            asked.activateServer(app)
            request(2, [asked])
            XCTAssertEqual(app.calls.count, 1, bundle)
        }
    }

    func testRequestsWithinFiftyMillisecondsGetOneMoreAnswerWhenTheIntervalEnds() {
        let zed = FakeClient("dev.zed.Zed")
        let active = controller(zed)
        active.activateServer(zed)
        request(1, [active])
        request(2, [active])
        request(3, [active])
        XCTAssertEqual(zed.calls.count, 1)
        wait { posted.count >= 2 }
        XCTAssertEqual(zed.calls.count, 2)
        XCTAssertEqual(posted.compactMap { $0["id"] as? Int }, [1, 3])
        XCTAssertGreaterThanOrEqual((zed.calls.last ?? 0) - (zed.calls.first ?? 0), 0.049)
    }

    func testActivationOpensOneConnectionToTheHelperAndAnnouncesTheInputMethod() {
        let zed = FakeClient("dev.zed.Zed")
        let safari = FakeClient("com.apple.Safari")
        let first = controller(zed)
        let second = controller(safari)
        first.activateServer(zed)
        second.activateServer(safari)
        first.activateServer(zed)
        XCTAssertEqual(lines.count, 1)
        XCTAssertEqual(connections.count, 1)
        XCTAssertEqual(connections.first.flatMap { streams[$0] }, Data("{\"cmd\":\"input\"}\n".utf8))
    }

    func testARequestFromTheHelperIsAnsweredOnTheSameConnectionAndNoNotificationIsUsed() {
        let zed = FakeClient("dev.zed.Zed")
        let active = controller(zed)
        let calls = distributedCalls {
            active.activateServer(zed)
            send(#"{"cmd":"caret","id":7}"#)
            wait { !posted.isEmpty }
            active.deactivateServer(zed)
        }
        XCTAssertEqual(calls, [])
        XCTAssertEqual(zed.calls.count, 1)
        XCTAssertEqual(connections.count, 1)
        XCTAssertEqual(connections.first.flatMap { streams[$0] }?.filter { $0 == 0x0A }.count, 2)
        XCTAssertEqual(connections.first.flatMap { streams[$0] }?.last, 0x0A)
        XCTAssertEqual(posted.count, 1)
        XCTAssertEqual(posted.first?["id"] as? Int, 7)
        XCTAssertEqual(posted.first?["bundle"] as? String, "dev.zed.Zed")
        XCTAssertEqual(posted.first?["x"] as? Double, 400)
        XCTAssertEqual(posted.first?["y"] as? Double, 500)
        XCTAssertEqual(posted.first?["w"] as? Double, 1)
        XCTAssertEqual(posted.first?["h"] as? Double, 17)
    }

    func testACaretThatIsNotANumberIsNotSent() {
        let zed = FakeClient("dev.zed.Zed", x: .nan)
        let active = controller(zed)
        let calls = distributedCalls {
            active.activateServer(zed)
            active.answer(1)
        }
        XCTAssertEqual(zed.calls.count, 1)
        XCTAssertEqual(calls, [])
        XCTAssertTrue(posted.isEmpty)
        XCTAssertEqual(lines.count, 1)
    }

    func testWhenTheHelperHangsUpAQueuedRequestDoesNotAskZedAndTheNextActivationReconnects() {
        let zed = FakeClient("dev.zed.Zed")
        let active = controller(zed)
        active.activateServer(zed)
        XCTAssertEqual(lines.count, 1)
        active.answer(1)
        active.answer(2)
        XCTAssertEqual(zed.calls.count, 1)
        hangUp()
        wait { FigxitInputController.helper == nil && FigxitInputController.queued == nil }
        XCTAssertNil(FigxitInputController.queued)
        XCTAssertEqual(zed.calls.count, 1)
        active.activateServer(zed)
        send(#"{"cmd":"caret","id":3}"#)
        wait { !posted.isEmpty }
        XCTAssertEqual(posted.compactMap { $0["id"] as? Int }, [3])
        XCTAssertEqual(zed.calls.count, 2)
    }

    func testAHelperThatStartsAfterZedWasActivatedGetsTheInputMethodAndItsRequestIsAnswered() {
        let zed = FakeClient("dev.zed.Zed")
        let active = controller(zed)
        stopHelper()
        active.activateServer(zed)
        XCTAssertNil(FigxitInputController.helper)
        startHelper()
        wait { !lines.isEmpty }
        XCTAssertEqual(connections.count, 1)
        XCTAssertEqual(connections.first.flatMap { streams[$0] }, Data("{\"cmd\":\"input\"}\n".utf8))
        send(#"{"cmd":"caret","id":5}"#)
        wait { !posted.isEmpty }
        XCTAssertEqual(posted.compactMap { $0["id"] as? Int }, [5])
        XCTAssertEqual(zed.calls.count, 1)
        wait { FigxitInputController.retry?.isValid != true }
        XCTAssertNotEqual(FigxitInputController.retry?.isValid, true)
        XCTAssertEqual(connections.count, 1)
    }

    func testWhenTheHelperRestartsWhileZedStaysActiveTheInputMethodConnectsAgain() {
        let zed = FakeClient("dev.zed.Zed")
        let active = controller(zed)
        active.activateServer(zed)
        XCTAssertEqual(lines.count, 1)
        stopHelper()
        wait { FigxitInputController.helper == nil }
        XCTAssertNil(FigxitInputController.helper)
        startHelper()
        wait { !lines.isEmpty }
        XCTAssertEqual(lines.count, 1)
        send(#"{"cmd":"caret","id":9}"#)
        wait { !posted.isEmpty }
        XCTAssertEqual(posted.compactMap { $0["id"] as? Int }, [9])
    }

    func testTheInputMethodStopsTryingToConnectOnceNeitherZedNorHerdrIsTheCurrentClient() {
        let zed = FakeClient("dev.zed.Zed")
        let safari = FakeClient("com.apple.Safari")
        let herdr = FakeClient("dev.herdr.app")
        let first = controller(zed)
        let second = controller(safari)
        let third = controller(herdr)
        stopHelper()
        first.activateServer(zed)
        XCTAssertEqual(FigxitInputController.retry?.isValid, true)
        second.activateServer(safari)
        wait { FigxitInputController.retry?.isValid != true }
        XCTAssertNotEqual(FigxitInputController.retry?.isValid, true)
        first.activateServer(zed)
        XCTAssertEqual(FigxitInputController.retry?.isValid, true)
        first.deactivateServer(zed)
        wait { FigxitInputController.retry?.isValid != true }
        XCTAssertNotEqual(FigxitInputController.retry?.isValid, true)
        third.activateServer(herdr)
        RunLoop.current.run(until: Date().addingTimeInterval(0.3))
        XCTAssertEqual(FigxitInputController.retry?.isValid, true)
        third.deactivateServer(herdr)
        wait { FigxitInputController.retry?.isValid != true }
        XCTAssertNotEqual(FigxitInputController.retry?.isValid, true)
        XCTAssertNil(FigxitInputController.helper)
    }

    func testWithoutAHelperListeningZedIsNotAskedAndNothingIsSent() {
        let zed = FakeClient("dev.zed.Zed")
        let active = controller(zed)
        close(helper)
        helper = -1
        let calls = distributedCalls {
            active.activateServer(zed)
            active.answer(1)
            FigxitInputController.answered = 0
            unlink(FigxitInputController.socketPath)
            active.activateServer(zed)
            active.answer(2)
        }
        XCTAssertNil(FigxitInputController.helper)
        XCTAssertEqual(zed.calls.count, 0)
        XCTAssertEqual(calls, [])
    }
}
