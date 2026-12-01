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

final class InputControllerTests: XCTestCase {
    private static var clients: [ObjectIdentifier: FakeClient] = [:]
    private var posted: [[String: Any]] = []

    override class func setUp() {
        super.setUp()
        let client: @convention(block) (AnyObject) -> AnyObject? = { clients[ObjectIdentifier($0)] }
        method_setImplementation(class_getInstanceMethod(IMKInputController.self, #selector(IMKInputController.client))!, imp_implementationWithBlock(client))
    }

    override func setUp() {
        super.setUp()
        FigxitInputController.answered = 0
        FigxitInputController.queued = nil
        FigxitInputController.post = { [weak self] in self?.posted.append($0) }
    }

    private func controller(_ client: FakeClient) -> FigxitInputController {
        let controller = FigxitInputController(server: nil, delegate: nil, client: client)!
        Self.clients[ObjectIdentifier(controller)] = client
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
        let last = expectation(description: "answer to the last request")
        FigxitInputController.post = { [weak self] info in
            self?.posted.append(info)
            if info["id"] as? Int == 3 { last.fulfill() }
        }
        request(1, [active])
        request(2, [active])
        request(3, [active])
        XCTAssertEqual(zed.calls.count, 1)
        wait(for: [last], timeout: 2)
        XCTAssertEqual(zed.calls.count, 2)
        XCTAssertEqual(posted.compactMap { $0["id"] as? Int }, [1, 3])
        XCTAssertGreaterThanOrEqual((zed.calls.last ?? 0) - (zed.calls.first ?? 0), 0.049)
    }
}
