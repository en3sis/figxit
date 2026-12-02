import AppKit
import XCTest
@testable import figxit_helper

final class HostTests: XCTestCase {
    private let terminal = Terminal(pid: 300, name: "Terminal", bundleId: "com.apple.Terminal")
    private let code = Terminal(pid: 510, name: "Code", bundleId: "com.microsoft.VSCode")
    private let ghostty = Terminal(pid: 610, name: "Ghostty", bundleId: "com.mitchellh.ghostty")
    private let safari = Terminal(pid: 710, name: "Safari", bundleId: "com.apple.Safari")

    private func host(of pid: pid_t, parents: [pid_t: pid_t], apps: [pid_t: (Terminal, NSApplication.ActivationPolicy)]) -> Terminal? {
        Geometry.host(of: pid, parent: { parents[$0] }, app: { apps[$0].map { (terminal: $0.0, policy: $0.1) } })
    }

    private func window(_ id: Int, owner: pid_t, layer: Int, frame: CGRect) -> [String: Any] {
        [kCGWindowNumber as String: id, kCGWindowOwnerPID as String: owner, kCGWindowLayer as String: layer,
         kCGWindowBounds as String: frame.dictionaryRepresentation]
    }

    private var windows: [[String: Any]] {
        [
            window(41, owner: 610, layer: 3, frame: CGRect(x: 0, y: 25, width: 1512, height: 400)),
            window(40, owner: 710, layer: 0, frame: CGRect(x: 0, y: 25, width: 1400, height: 875)),
            window(42, owner: 610, layer: 0, frame: CGRect(x: 200, y: 100, width: 960, height: 640)),
            window(30, owner: 300, layer: 0, frame: CGRect(x: 80, y: 60, width: 900, height: 600)),
        ]
    }

    private func target(pid: Int? = 4242, client: Int? = nil, seen: [Int: (window: Int?, floating: Bool)] = [:],
                        hosts: [pid_t: Terminal], trusted: Bool = true, frontmost: Terminal?, focused: pid_t?,
                        windows list: [[String: Any]]? = nil, focusedWindow: CGRect? = nil) -> Result<Target, Refusal> {
        Geometry.target(pid: pid, client: client, seen: seen, host: { hosts[$0] }, trusted: trusted,
                        frontmost: { frontmost }, focused: { focused }, windows: { list ?? self.windows }, focusedWindow: { _ in focusedWindow })
    }

    private func refusal(_ result: Result<Target, Refusal>) -> Refusal? {
        if case .failure(let refusal) = result { return refusal }
        return nil
    }

    private func show(_ decided: Result<Target, Refusal>, trusted: Bool = true, caret: Bool = false,
                      located: (placement: Placement?, split: Bool) = (nil, false), electron: Bool = false)
        -> (shown: Shown, located: [pid_t], offers: [Offer], carets: Int) {
        var locates: [pid_t] = []
        var offers: [Offer] = []
        var carets = 0
        let grid = try! JSONDecoder().decode(Grid.self, from: Data(#"{"cols":120,"rows":30,"col":4,"row":2}"#.utf8))
        let shown = Geometry.show(decided, grid: grid, trusted: trusted, caret: { _ in carets += 1; return caret },
                                  locate: { _, terminal, _ in locates.append(terminal.pid); return located }, electron: { _ in electron },
                                  offer: { offers.append($0) })
        return (shown, locates, offers, carets)
    }

    private let placement = Placement(source: "cg", surface: Rect(CGRect(x: 80, y: 60, width: 900, height: 600)),
                                      cellW: 7.5, cellH: 18, x: 110, yTop: 132, yBelow: 150)

    func testShellHostIsTheTerminalAboveItsLoginProcess() {
        let found = host(of: 500, parents: [500: 400, 400: 300, 300: 1], apps: [300: (terminal, .regular)])
        XCTAssertEqual(found?.pid, 300)
        XCTAssertEqual(found?.bundleId, "com.apple.Terminal")
    }

    func testEditorHelperProcessWithoutADockIconIsSkippedForVSCodeAboveIt() {
        let helper = Terminal(pid: 550, name: "Code Helper", bundleId: "com.microsoft.VSCode.helper")
        let found = host(of: 560, parents: [560: 550, 550: 510, 510: 1], apps: [550: (helper, .accessory), 510: (code, .regular)])
        XCTAssertEqual(found?.pid, 510)
        XCTAssertEqual(found?.bundleId, "com.microsoft.VSCode")
    }

    func testTerminalWithoutADockIconIsTheHostWhenNoRegularAppIsAboveIt() {
        XCTAssertEqual(host(of: 620, parents: [620: 610, 610: 1], apps: [610: (ghostty, .accessory)])?.bundleId, "com.mitchellh.ghostty")
        XCTAssertEqual(host(of: 920, parents: [920: 910, 910: 900, 900: 610, 610: 1], apps: [610: (ghostty, .accessory)])?.pid, 610)
        XCTAssertNil(host(of: 620, parents: [620: 610, 610: 1], apps: [610: (ghostty, .prohibited)]))
    }

    func testHiddenQuickTerminalStaysTheHostSoALateListIsRefusedAndTheNextIsPlacedOnIt() throws {
        let found = try XCTUnwrap(host(of: 620, parents: [620: 610, 610: 1], apps: [610: (ghostty, .accessory)]))
        let hidden = windows.filter { $0[kCGWindowOwnerPID as String] as? pid_t != 610 }
        XCTAssertEqual(refusal(target(pid: 620, hosts: [620: found], frontmost: safari, focused: safari.pid, windows: hidden)), .behind)
        let shown = try target(pid: 620, hosts: [620: found], frontmost: safari, focused: ghostty.pid).get()
        XCTAssertEqual(shown.terminal.pid, 610)
        XCTAssertTrue(shown.floating)
        XCTAssertEqual(shown.window?.id, 41)
    }

    func testShellWhoseParentsEndAtLaunchdHasNoHost() {
        XCTAssertNil(host(of: 820, parents: [820: 810, 810: 1], apps: [:]))
        XCTAssertNil(host(of: 830, parents: [:], apps: [:]))
        XCTAssertNil(host(of: 840, parents: [840: 840], apps: [:]))
    }

    func testTmuxClientLeadsToTheTerminalItRunsIn() {
        let found = host(of: 920, parents: [920: 910, 910: 900, 900: 610, 610: 1], apps: [610: (ghostty, .regular)])
        XCTAssertEqual(found?.pid, 610)
    }

    func testParentPidComesFromTheKernel() {
        XCTAssertEqual(Geometry.parentPid(getpid()), getppid())
    }

    func testShowWhoseTerminalIsBehindAnotherAppIsRefused() {
        XCTAssertEqual(refusal(target(hosts: [4242: ghostty], frontmost: safari, focused: safari.pid)), .behind)
        XCTAssertEqual(refusal(target(hosts: [4242: ghostty], frontmost: safari, focused: nil)), .behind)
        XCTAssertEqual(refusal(target(hosts: [4242: terminal], frontmost: nil, focused: nil)), .behind)
    }

    func testTmuxShowIsCheckedAgainstTheTerminalOfItsClientNotOfItsShell() {
        let hosts: [pid_t: Terminal] = [920: ghostty]
        XCTAssertEqual(try target(client: 920, hosts: hosts, frontmost: ghostty, focused: nil).get().terminal.pid, 610)
        XCTAssertEqual(refusal(target(client: 920, hosts: hosts, frontmost: safari, focused: nil)), .behind)
    }

    func testShowWhoseTerminalIsFrontmostIsPlacedOnItsWindowWithoutAskingAccessibility() throws {
        let found = try Geometry.target(pid: 4242, client: nil, seen: [:], host: { $0 == 4242 ? self.terminal : nil }, trusted: true,
                                        frontmost: { self.terminal }, focused: { XCTFail("asked for the focused app"); return nil },
                                        windows: { self.windows }).get()
        XCTAssertEqual(found.terminal.pid, 300)
        XCTAssertFalse(found.floating)
        XCTAssertEqual(found.window?.id, 30)
    }

    func testQuickTerminalThatIsFocusedButNotFrontmostIsPlacedOnItsFloatingWindow() throws {
        let found = try target(hosts: [4242: ghostty], frontmost: safari, focused: ghostty.pid).get()
        XCTAssertEqual(found.terminal.bundleId, "com.mitchellh.ghostty")
        XCTAssertTrue(found.floating)
        XCTAssertEqual(found.window?.id, 41)
    }

    func testQuickTerminalOverGhosttyItselfIsPlacedOnGhosttysWindow() throws {
        let found = try target(hosts: [4242: ghostty], frontmost: ghostty, focused: nil).get()
        XCTAssertFalse(found.floating)
        XCTAssertEqual(found.window?.id, 42)
    }

    func testShowWithoutAHostUsesTheFrontApp() throws {
        let found = try target(hosts: [:], frontmost: terminal, focused: nil).get()
        XCTAssertEqual(found.terminal.pid, 300)
        XCTAssertFalse(found.floating)
        XCTAssertEqual(refusal(target(hosts: [:], frontmost: nil, focused: nil)), .behind)
    }

    func testShowInAnotherWindowThanTheSessionsLastShowIsRefused() {
        let moved = [window(31, owner: 300, layer: 0, frame: CGRect(x: 80, y: 60, width: 900, height: 600))]
        XCTAssertEqual(refusal(target(seen: [4242: (30, false)], hosts: [4242: terminal], frontmost: terminal, focused: nil, windows: moved)), .moved)
        XCTAssertNil(refusal(target(seen: [4242: (30, false)], hosts: [4242: terminal], frontmost: terminal, focused: nil)))
        XCTAssertNil(refusal(target(seen: [4343: (30, false)], hosts: [4242: terminal], frontmost: terminal, focused: nil, windows: moved)))
        XCTAssertNil(refusal(target(pid: nil, seen: [4242: (30, false)], hosts: [:], frontmost: terminal, focused: nil, windows: moved)))
    }

    func testLateListIsCheckedAgainstTheWindowOfItsOwnShellAfterAnotherShellShowedOne() {
        var seen = Geometry.remember(4242, window: 30, floating: false, in: [:], running: { _ in true })
        seen = Geometry.remember(4343, window: 31, floating: false, in: seen, running: { _ in true })
        let tab = [window(31, owner: 300, layer: 0, frame: CGRect(x: 80, y: 60, width: 900, height: 600))]
        XCTAssertEqual(refusal(target(pid: 4242, seen: seen, hosts: [4242: terminal], frontmost: terminal, focused: nil, windows: tab)), .moved)
        XCTAssertNil(refusal(target(pid: 4343, seen: seen, hosts: [4343: terminal], frontmost: terminal, focused: nil, windows: tab)))
    }

    func testShellWindowsAreForgottenWhenTheShellEndsAndKeptToACap() throws {
        let seen = Geometry.remember(3, window: 33, floating: false, in: [1: (31, false), 2: (32, true)], running: { $0 != 1 })
        XCTAssertEqual(seen.keys.sorted(), [2, 3])
        XCTAssertEqual(seen[2]?.window, 32)
        XCTAssertEqual(seen[2]?.floating, true)
        XCTAssertEqual(seen[3]?.window, 33)
        let full = Dictionary(uniqueKeysWithValues: (100..<140).map { ($0, (window: Int?.some($0), floating: false)) })
        let capped = Geometry.remember(99, window: 99, floating: false, in: full, cap: 32, running: { _ in true })
        XCTAssertEqual(capped.count, 32)
        XCTAssertEqual(capped[99]?.window, 99)
        let ended = try Process.run(URL(fileURLWithPath: "/usr/bin/true"), arguments: [])
        ended.waitUntilExit()
        XCTAssertTrue(Geometry.isRunning(Int(getpid())))
        XCTAssertFalse(Geometry.isRunning(Int(ended.processIdentifier)))
        XCTAssertFalse(Geometry.isRunning(0))
        XCTAssertFalse(Geometry.isRunning(-1))
    }

    func testShellWhoseWindowChangedGetsItsNextListInTheNewWindow() {
        let moved = [window(31, owner: 300, layer: 0, frame: CGRect(x: 80, y: 60, width: 900, height: 600))]
        var seen: [Int: (window: Int?, floating: Bool)] = [4242: (30, false), 4343: (30, false)]
        let refused = show(target(seen: seen, hosts: [4242: terminal], frontmost: terminal, focused: nil, windows: moved)).shown
        guard case .refused(.moved) = refused else { return XCTFail("the first list in the new window was not refused") }
        seen = Geometry.remember(refused, pid: 4242, seen: seen, hosts: [:], running: { _ in true }).seen
        XCTAssertEqual(seen.keys.sorted(), [4343])
        let next = show(target(seen: seen, hosts: [4242: terminal], frontmost: terminal, focused: nil, windows: moved), located: (placement, false)).shown
        guard case .placed(let placed, _) = next else { return XCTFail("the next list was not placed") }
        XCTAssertEqual(placed.window?.id, 31)
        seen = Geometry.remember(next, pid: 4242, seen: seen, hosts: [:], running: { _ in true }).seen
        XCTAssertEqual(seen[4242]?.window, 31)
        XCTAssertEqual(seen[4343]?.window, 30)
        XCTAssertNil(refusal(target(seen: seen, hosts: [4242: terminal], frontmost: terminal, focused: nil, windows: moved)))
    }

    func testOnlyAShowRefusedBecauseItsTerminalIsBehindForgetsTheTerminalsFoundForShells() {
        let seen: [Int: (window: Int?, floating: Bool)] = [4242: (30, false)]
        let hosts: [pid_t: Terminal?] = [4242: terminal, 920: ghostty, 830: nil]
        let behind = Geometry.remember(.refused(.behind), pid: 4242, seen: seen, hosts: hosts, running: { _ in true })
        XCTAssertTrue(behind.hosts.isEmpty)
        XCTAssertEqual(behind.seen[4242]?.window, 30)
        let shown = Target(terminal: terminal, floating: false, window: (30, CGRect(x: 80, y: 60, width: 900, height: 600)))
        for outcome in [Shown.refused(.floatingWithoutAccess), .refused(.moved), .refused(.unplaced), .caret(shown), .placed(shown, placement)] {
            XCTAssertEqual(Geometry.remember(outcome, pid: 4242, seen: seen, hosts: hosts, running: { _ in true }).hosts.keys.sorted(), [830, 920, 4242], "\(outcome)")
        }
    }

    func testShowAtTheCaretIsRememberedForItsShellAndAShowWithoutAShellPidIsNot() {
        let shown = Target(terminal: terminal, floating: false, window: (30, CGRect(x: 80, y: 60, width: 900, height: 600)))
        let caret = Geometry.remember(.caret(shown), pid: 4242, seen: [:], hosts: [:], running: { _ in true })
        XCTAssertEqual(caret.seen[4242]?.window, 30)
        XCTAssertEqual(caret.seen[4242]?.floating, false)
        let anonymous = Geometry.remember(.placed(shown, placement), pid: nil, seen: [4343: (31, false)], hosts: [:], running: { _ in true })
        XCTAssertEqual(anonymous.seen.keys.sorted(), [4343])
        XCTAssertEqual(anonymous.seen[4343]?.window, 31)
    }

    func testQuickTerminalOverGhosttyAndOverAnotherAppIsTheSameWindowForTheSession() {
        XCTAssertNil(refusal(target(seen: [4242: (41, true)], hosts: [4242: ghostty], frontmost: ghostty, focused: nil)))
        XCTAssertNil(refusal(target(seen: [4242: (42, false)], hosts: [4242: ghostty], frontmost: safari, focused: ghostty.pid)))
        XCTAssertEqual(refusal(target(seen: [4242: (40, true)], hosts: [4242: ghostty], frontmost: safari, focused: ghostty.pid)), .moved)
    }

    func testQuickTerminalWithoutAccessibilityIsRefusedWithTheAccessibilityStep() {
        XCTAssertEqual(refusal(target(hosts: [4242: ghostty], trusted: false, frontmost: safari, focused: nil)), .floatingWithoutAccess)
        let normal = windows.filter { $0[kCGWindowNumber as String] as? Int != 41 }
        XCTAssertEqual(refusal(target(hosts: [4242: ghostty], trusted: false, frontmost: safari, focused: nil, windows: normal)), .behind)
        XCTAssertEqual(refusal(target(hosts: [4242: ghostty], trusted: true, frontmost: safari, focused: safari.pid)), .behind)
        XCTAssertEqual(refusal(target(hosts: [4242: terminal], trusted: false, frontmost: safari, focused: nil)), .behind)
    }

    func testRefusedShowNeverReachesTheCaretLocateOrASetupOffer() {
        for refused in [Refusal.behind, .moved] {
            let result = show(.failure(refused), trusted: false, caret: true, located: (nil, true))
            guard case .refused(let refusal) = result.shown else { return XCTFail("\(refused) was shown") }
            XCTAssertEqual(refusal, refused)
            XCTAssertEqual(result.located, [])
            XCTAssertEqual(result.offers, [])
            XCTAssertEqual(result.carets, 0)
        }
    }

    func testQuickTerminalWithoutAccessibilityOffersOnlyTheAccessibilityStep() {
        let result = show(.failure(.floatingWithoutAccess), trusted: false, located: (nil, true))
        guard case .refused(.floatingWithoutAccess) = result.shown else { return XCTFail("not refused") }
        XCTAssertEqual(result.offers, [.floating])
        XCTAssertEqual(result.located, [])
    }

    func testSplitPaneWithoutAccessibilityIsRefusedWithThePaneStep() {
        let result = show(.success(Target(terminal: terminal, floating: false, window: nil)), trusted: false, located: (nil, true))
        guard case .refused(.unplaced) = result.shown else { return XCTFail("not refused") }
        XCTAssertEqual(result.located, [300])
        XCTAssertEqual(result.offers, [.pane])
    }

    func testSplitPaneInAnElectronAppWithAccessibilityIsRefusedWithTheTreeStep() throws {
        try XCTSkipIf(Geometry.editorTree, "the editor tree setting is on in this test domain")
        let target = Target(terminal: terminal, floating: false, window: nil)
        let electron = show(.success(target), located: (nil, true), electron: true)
        guard case .refused(.unplaced) = electron.shown else { return XCTFail("not refused") }
        XCTAssertEqual(electron.offers, [.tree])
        XCTAssertEqual(show(.success(target), located: (nil, true)).offers, [])
    }

    func testShowInFrontIsPlacedOnItsTerminal() {
        let result = show(.success(Target(terminal: terminal, floating: false, window: (30, CGRect(x: 80, y: 60, width: 900, height: 600)))),
                          located: (placement, false))
        guard case .placed(let target, let placed) = result.shown else { return XCTFail("not placed") }
        XCTAssertEqual(target.terminal.pid, 300)
        XCTAssertEqual(placed.x, 110)
        XCTAssertEqual(result.located, [300])
        XCTAssertEqual(result.offers, [])
    }

    func testZedShowInFrontGoesToTheCaret() {
        let result = show(.success(Target(terminal: terminal, floating: false, window: nil)), caret: true, located: (placement, false))
        guard case .caret = result.shown else { return XCTFail("not at the caret") }
        XCTAssertEqual(result.located, [])
    }

    func testShowRightAfterASwitchToAnotherWindowOfTheTerminalIsPlacedOnTheWindowItReportsAsFocused() throws {
        let left = CGRect(x: 80, y: 60, width: 900, height: 600)
        let right = CGRect(x: 1000, y: 60, width: 900, height: 600)
        let stale = [window(30, owner: 300, layer: 0, frame: left), window(31, owner: 300, layer: 0, frame: right)]
        let found = try target(seen: [4242: (31, false)], hosts: [4242: terminal], frontmost: terminal, focused: nil, windows: stale, focusedWindow: right).get()
        XCTAssertEqual(found.window?.id, 31)
        XCTAssertEqual(found.window?.frame, right)
        XCTAssertEqual(refusal(target(seen: [4242: (31, false)], hosts: [4242: terminal], trusted: false, frontmost: terminal, focused: nil,
                                      windows: stale, focusedWindow: right)), .moved)
    }

    func testFocusedWindowFrameThatMatchesNoWindowLeavesTheFrontWindow() {
        let list = [window(30, owner: 300, layer: 0, frame: CGRect(x: 80, y: 60, width: 900, height: 600)),
                    window(31, owner: 300, layer: 0, frame: CGRect(x: 1000, y: 60, width: 900, height: 600))]
        XCTAssertEqual(Geometry.window(in: list, pid: 300, layers: 0...0, focused: CGRect(x: 1000.5, y: 60, width: 900, height: 600.5))?.id, 31)
        XCTAssertEqual(Geometry.window(in: list, pid: 300, layers: 0...0, focused: CGRect(x: 500, y: 60, width: 900, height: 600))?.id, 30)
        XCTAssertEqual(Geometry.window(in: list, pid: 300, layers: 0...0, focused: CGRect(x: 1000, y: 60, width: 50, height: 50))?.id, 30)
    }

    func testWindowsAboveLayerZeroAreTakenOnlyWhenAsked() {
        XCTAssertEqual(Geometry.window(in: windows, pid: 610, layers: 0...Int.max)?.id, 41)
        XCTAssertEqual(Geometry.window(in: windows, pid: 610, layers: 0...0)?.id, 42)
        XCTAssertEqual(Geometry.window(in: windows, pid: 710, layers: 0...Int.max)?.id, 40)
        XCTAssertNil(Geometry.window(in: windows, pid: 710, layers: 1...Int.max))
    }

    func testShowCarriesTheShellPidAndTheTmuxClientPid() throws {
        let line = Data(#"{"cmd":"show","id":7,"pid":4242,"client":4321,"grid":{"cols":120,"rows":30,"col":4,"row":2},"items":[{"label":"deploy"}]}"#.utf8)
        let request = try JSONDecoder().decode(Request.self, from: line)
        XCTAssertEqual(request.pid, 4242)
        XCTAssertEqual(request.client, 4321)
    }
}
