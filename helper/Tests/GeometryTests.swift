import XCTest
@testable import figxit_helper

final class GeometryTests: XCTestCase {
    private let window = CGRect(x: 100, y: 80, width: 987, height: 777)
    private let textArea = CGRect(x: 0, y: -245, width: 580, height: 689)
    private let scrollArea = CGRect(x: 0, y: 91, width: 597, height: 353)
    private static let electronApps = ["com.microsoft.VSCode", "com.todesktop.230313mzl4w4u92", "com.exafunction.windsurf"]
    private static let otherApps = ["com.googlecode.iterm2", "net.kovidgoyal.kitty", "com.github.wez.wezterm", "com.mitchellh.ghostty"]
    private static let apps = FileManager.default.temporaryDirectory.appendingPathComponent("figxit-apps-\(UUID().uuidString)")

    override class func setUp() {
        super.setUp()
        for app in electronApps + otherApps {
            let frameworks = bundle(app).appendingPathComponent("Contents/Frameworks")
            let folder = electronApps.contains(app) ? frameworks.appendingPathComponent("Electron Framework.framework") : frameworks
            try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        }
    }

    override class func tearDown() {
        try? FileManager.default.removeItem(at: apps)
        super.tearDown()
    }

    private static func bundle(_ app: String) -> URL {
        apps.appendingPathComponent("\(app).app")
    }

    private func grid(_ json: String) -> Grid {
        try! JSONDecoder().decode(Grid.self, from: Data(json.utf8))
    }

    private func fitGrid(grid: Grid, base: CGRect, focused: Bool, scale: CGFloat, physical: Bool) -> (placement: Placement?, split: Bool) {
        let policy = TerminalProfile.policy(for: physical ? "net.kovidgoyal.kitty" : "", grid: grid, ghostty: .shared, tabs: nil)
        return Geometry.fit(grid: grid, base: base, focused: focused, scale: scale, policy: policy)
    }

    private func fit(_ json: String, base: CGRect? = nil, focused: Bool = false) -> (placement: Placement?, split: Bool) {
        fitGrid(grid: grid(json), base: base ?? window, focused: focused, scale: 1, physical: false)
    }

    private func surface(_ frame: CGRect, in parent: CGRect?, role: String? = "AXScrollArea") -> CGRect? {
        Geometry.visibleSurface(frame, parentRole: role, parentFrame: parent)
    }

    private func place(_ json: String, in app: String, surface: CGRect? = nil, window: CGRect) -> (placement: Placement?, split: Bool) {
        Geometry.place(grid: grid(json), terminal: Terminal(pid: 1, name: nil, bundleId: app), surface: surface, window: window, scale: 2,
                       bundle: { _ in Self.bundle(app) })
    }

    private func requestTree(pid: pid_t, app: String, wanted: Bool, writes: inout [pid_t]) -> Bool {
        Geometry.requestTree(Terminal(pid: pid, name: nil, bundleId: app), wanted: wanted, bundle: { _ in Self.bundle(app) },
                             write: { writes.append($0) })
    }

    private func follow(_ current: (id: Int, frame: CGRect)?, caret: Bool = false, placement: Placement? = nil, locates: inout [CGRect?]) -> Follow {
        Geometry.follow(current, window: 30, frame: window, grid: grid(#"{"cols":120,"rows":35,"col":6,"row":2}"#),
                        terminal: Terminal(pid: 1, name: nil, bundleId: "com.apple.Terminal"), caret: { _ in caret },
                        locate: { _, _, frame in locates.append(frame); return (placement, false) })
    }

    func testShellThatFillsTheWindowIsPlaced() {
        let result = fit(#"{"cols":120,"rows":35,"col":6,"row":2,"cellPxW":8,"cellPxH":21,"pane":true}"#)
        XCTAssertFalse(result.split)
        XCTAssertEqual(result.placement?.x, 148)
        XCTAssertEqual(result.placement?.yTop, 80 + 42 + 42)
    }

    private func refresh(_ ghostty: Ghostty) {
        let changed = expectation(description: "Ghostty settings loaded")
        ghostty.onChange = { changed.fulfill() }
        ghostty.prepare()
        wait(for: [changed], timeout: 2)
        ghostty.onChange = nil
    }

    func testGhosttyKeepsThePreviousPaddingDuringASlowRefresh() throws {
        let file = Self.apps.appendingPathComponent("slow")
        let release = DispatchSemaphore(value: 0)
        let ghostty = Ghostty(files: [file]) {
            if !FileManager.default.fileExists(atPath: file.path) { return "window-padding-x = 12" }
            _ = release.wait(timeout: .now() + 2)
            return "window-padding-x = 6"
        }
        refresh(ghostty)
        try Data().write(to: file)
        let cursor = grid(#"{"cols":80,"rows":24,"col":0,"row":0}"#)
        XCTAssertEqual(ghostty.padded(cursor).padX, 12)
        release.signal()
        refresh(ghostty)
        XCTAssertEqual(ghostty.padded(cursor).padX, 6)
    }

    func testGhosttyPaddingFollowsConfigChangesAndRespectsZero() throws {
        let config = Self.apps.appendingPathComponent("config")
        let included = Self.apps.appendingPathComponent("padding")
        var reads = 0
        let ghostty = Ghostty(files: [config]) {
            reads += 1
            guard let text = try? String(contentsOf: included, encoding: .utf8) else { return "config-file = \(included.path)" }
            return "config-file = \(included.path)\n" + text
        }
        let cursor = grid(#"{"cols":100,"rows":30,"col":3,"row":1,"cellPxW":8,"cellPxH":20,"pane":true}"#)
        let area = CGRect(x: 0, y: 0, width: 824, height: 632)
        func position(_ grid: Grid, app: String = Ghostty.bundleID) -> Placement? {
            Geometry.place(grid: grid, terminal: Terminal(pid: 1, name: nil, bundleId: app), surface: area, window: nil,
                           scale: 1, ghostty: ghostty).placement
        }
        XCTAssertEqual(position(cursor, app: "unknown")?.x, 24)
        XCTAssertEqual(reads, 0)
        refresh(ghostty)
        XCTAssertEqual(position(cursor)?.x, 26)
        XCTAssertEqual(position(cursor)?.yBelow, 42)
        XCTAssertEqual(reads, 1)
        try "window-padding-x = 12\nwindow-padding-y = 16".write(to: included, atomically: true, encoding: .utf8)
        refresh(ghostty)
        XCTAssertEqual(position(cursor)?.x, 36)
        XCTAssertEqual(position(cursor)?.yBelow, 56)
        XCTAssertEqual(reads, 2)
        let explicit = grid(#"{"cols":100,"rows":30,"col":3,"row":1,"cellPxW":8,"cellPxH":20,"padX":0,"padY":0}"#)
        XCTAssertEqual(position(explicit)?.x, 24)
        try "window-padding-x = 0\nwindow-padding-y = 0".write(to: included, atomically: true, encoding: .utf8)
        refresh(ghostty)
        XCTAssertEqual(position(cursor)?.yBelow, 40)
        try FileManager.default.removeItem(at: included)
        refresh(ghostty)
        XCTAssertEqual(position(cursor)?.yBelow, 42)
    }

    func testGhosttyBalancesTmuxAndFocusedSplitPanes() {
        let ghostty = Ghostty(files: [Self.apps]) { "window-padding-x = 8\nwindow-padding-y = 10\nwindow-padding-balance = true" }
        refresh(ghostty)
        let terminal = Terminal(pid: 1, name: nil, bundleId: Ghostty.bundleID)
        let frame = CGRect(x: 100, y: 50, width: 820, height: 628)
        let tmux = grid(#"{"cols":100,"rows":30,"col":4,"row":2,"cellPxW":16,"cellPxH":40}"#)
        let full = CGRect(x: 100, y: 22, width: 820, height: 656)
        let result = Geometry.place(grid: tmux, terminal: terminal, surface: nil, window: full, scale: 2, ghostty: ghostty)
        XCTAssertEqual(result.placement?.x, 142)
        XCTAssertEqual(result.placement?.yBelow, 122)
        let split = grid(#"{"cols":100,"rows":30,"col":4,"row":2,"cellPxW":16,"cellPxH":40,"pane":true}"#)
        let wide = CGRect(x: 100, y: 22, width: 1640, height: 656)
        XCTAssertTrue(Geometry.place(grid: split, terminal: terminal, surface: nil, window: wide, scale: 2, ghostty: ghostty).split)
        let focused = Geometry.place(grid: split, terminal: terminal, surface: frame, window: wide, scale: 2, ghostty: ghostty)
        XCTAssertEqual(focused.placement?.x, 142)
        XCTAssertEqual(focused.placement?.yBelow, 122)
    }

    func testBalancedPaddingRoundsInDevicePixelsBelowTheTitlebar() throws {
        let cursor = grid(#"{"cols":100,"rows":30,"col":3,"row":1,"cellPxW":12,"cellPxH":30,"balance":"equal","pane":true}"#)
        let base = CGRect(x: 100, y: 50, width: 811, height: 643)
        let fit = try XCTUnwrap(fitGrid(grid: cursor, base: base, focused: false, scale: 1.5, physical: true).placement)
        XCTAssertEqual(fit.x, 124 + 8.0 / 1.5, accuracy: 0.001)
        XCTAssertEqual(fit.yBelow, 118 + 11.0 / 1.5, accuracy: 0.001)
    }

    func testBalancedPaddingPlacesTheListUnderTheTypedLine() {
        func placed(_ balance: String, height: CGFloat = 1292, focused: Bool = true) -> Placement? {
            fit(#"{"cols":91,"rows":66,"col":2,"row":3,"cellPxW":9,"cellPxH":19,"padX":16,"padY":10\#(balance)}"#,
                base: CGRect(x: 1707, y: 62, width: 853, height: height), focused: focused).placement
        }
        let on = #","balance":"true""#
        XCTAssertEqual(placed("")?.yBelow, 62 + 10 + 57 + 19)
        XCTAssertEqual(placed(on)?.yBelow, 62 + 19 + 57 + 19)
        XCTAssertEqual(placed(on)?.x, 1707 + 17 + 18)
        XCTAssertEqual(placed(on, height: 1298)?.yTop, 62 + 20 + 57)
        XCTAssertEqual(placed(#","balance":"equal""#, height: 1298)?.yTop, 62 + 22 + 57)
        XCTAssertEqual(placed(on, height: 1324, focused: false)?.yTop, 62 + 28 + 20 + 57)
    }

    func testHalfWidthPaneWithoutAccessibilityIsASplit() {
        let result = fit(#"{"cols":58,"rows":33,"col":6,"row":0,"cellPxW":8,"cellPxH":21,"pane":true}"#)
        XCTAssertNil(result.placement)
        XCTAssertTrue(result.split)
    }

    func testTmuxInHalfTheWindowIsASplit() {
        let result = fit(#"{"cols":58,"rows":33,"col":6,"row":0,"cellPxW":8,"cellPxH":21}"#)
        XCTAssertNil(result.placement)
        XCTAssertTrue(result.split)
    }

    func testFocusedPaneIsPlacedInsideThePane() {
        let pane = CGRect(x: 594, y: 141, width: 476, height: 715)
        let result = fit(#"{"cols":58,"rows":33,"col":6,"row":1,"cellPxW":8,"cellPxH":21,"pane":true}"#, base: pane, focused: true)
        XCTAssertEqual(result.placement?.source, "ax")
        XCTAssertEqual(result.placement?.x, 594 + 48)
        XCTAssertEqual(result.placement?.yTop, 141 + 21)
    }

    func testEditorTerminalWithoutCellSizeUsesTheSurface() {
        let screen = CGRect(x: 455, y: 525, width: 1256, height: 425)
        let result = fit(#"{"cols":149,"rows":25,"col":8,"row":3,"pane":true}"#, base: screen, focused: true)
        XCTAssertEqual(result.placement?.cellH, 17)
        XCTAssertEqual(result.placement!.x, 455 + 8 * 1256 / 149, accuracy: 0.001)
        XCTAssertEqual(result.placement?.yTop, 525 + 51)
    }

    func testCellSizeInPixelsOnARetinaScreenStillFits() {
        let result = fitGrid(
            grid: grid(#"{"cols":120,"rows":35,"col":0,"row":0,"cellPxW":16,"cellPxH":42,"pane":true}"#),
            base: window, focused: false, scale: 2, physical: false
        )
        XCTAssertFalse(result.split)
        XCTAssertEqual(result.placement?.cellW, 8)
    }

    func testTerminalAppTextAreaIsClippedToItsScrollArea() {
        XCTAssertEqual(surface(textArea, in: scrollArea), CGRect(x: 0, y: 91, width: 580, height: 353))
        let large = CGRect(x: 0, y: -1148, width: 2540, height: 2593)
        XCTAssertEqual(surface(large, in: CGRect(x: 0, y: 98, width: 2557, height: 1333)), CGRect(x: 0, y: 98, width: 2540, height: 1333))
    }

    func testTerminalAppRowsAfterClearCountFromTheTopOfTheScrollArea() throws {
        let base = try XCTUnwrap(surface(textArea, in: scrollArea))
        for row in [0, 12, 23] {
            let json = #"{"cols":80,"rows":24,"col":2,"row":\#(row),"padX":0,"padY":0,"pane":true,"cellPxW":\#(580.0 / 80),"cellPxH":\#(353.0 / 24)}"#
            let placement = try XCTUnwrap(fitGrid(grid: grid(json), base: base, focused: true, scale: 2, physical: false).placement)
            XCTAssertEqual(placement.x, 14.5)
            XCTAssertEqual(placement.yTop, 91 + Double(row) * 353 / 24, accuracy: 0.001)
        }
    }

    func testOnlyAScrollAreaParentClipsTheSurface() {
        for role in ["AXGroup", "AXSplitGroup", "AXWindow", "?", nil] {
            XCTAssertEqual(surface(textArea, in: scrollArea, role: role), textArea)
        }
    }

    func testSurfaceWithoutAParentFrameIsUnchanged() {
        XCTAssertEqual(surface(window, in: nil), window)
    }

    func testSurfaceInsideItsScrollAreaIsUnchanged() {
        let pane = CGRect(x: 594, y: 141, width: 476, height: 715)
        XCTAssertEqual(surface(pane, in: CGRect(x: 594, y: 141, width: 491, height: 715)), pane)
        XCTAssertEqual(surface(pane, in: CGRect(x: 0, y: 25, width: 1920, height: 1055)), pane)
    }

    func testShortTerminalAppWindowDoesNotFallBackToTheWholeDocument() {
        XCTAssertNil(surface(textArea, in: CGRect(x: 0, y: 356.65, width: 597, height: 87.35)))
    }

    func testSurfaceThatMissesItsScrollAreaIsSkipped() {
        XCTAssertNil(surface(textArea, in: CGRect(x: 1000, y: 91, width: 597, height: 353)))
        XCTAssertNil(surface(textArea, in: CGRect(x: 0, y: 444, width: 597, height: 353)))
        XCTAssertNil(surface(textArea, in: CGRect(x: 575, y: 439, width: 597, height: 353)))
    }

    func testSurfaceOf100PointsOrLessIsSkipped() {
        XCTAssertNil(surface(CGRect(x: 0, y: 0, width: 100, height: 689), in: nil))
        XCTAssertNil(surface(CGRect(x: 0, y: 0, width: 580, height: 100), in: nil))
        XCTAssertNil(surface(textArea, in: CGRect(x: 480, y: 91, width: 597, height: 353)))
        XCTAssertNil(surface(textArea, in: CGRect(x: 0, y: 344, width: 597, height: 353)))
        XCTAssertEqual(surface(textArea, in: CGRect(x: 479, y: 91, width: 597, height: 353)), CGRect(x: 479, y: 91, width: 101, height: 353))
        XCTAssertEqual(surface(textArea, in: CGRect(x: 0, y: 343, width: 597, height: 353)), CGRect(x: 0, y: 343, width: 580, height: 101))
    }

    func testAppsNotBuiltOnElectronGetNoTreeRequest() {
        var writes: [pid_t] = []
        for (pid, app) in zip(70001..., Self.otherApps) {
            XCTAssertFalse(requestTree(pid: pid_t(pid), app: app, wanted: true, writes: &writes))
        }
        XCTAssertEqual(writes, [])
    }

    func testOtherEditorBuiltOnElectronGetsOneTreeRequestWhileTheSettingIsOn() {
        var writes: [pid_t] = []
        XCTAssertFalse(requestTree(pid: 70301, app: "com.exafunction.windsurf", wanted: false, writes: &writes))
        XCTAssertTrue(requestTree(pid: 70302, app: "com.exafunction.windsurf", wanted: true, writes: &writes))
        XCTAssertFalse(requestTree(pid: 70302, app: "com.exafunction.windsurf", wanted: true, writes: &writes))
        XCTAssertEqual(writes, [70302])
    }

    func testEditorsGetNoTreeRequestWhileTheSettingIsOff() {
        var writes: [pid_t] = []
        XCTAssertFalse(requestTree(pid: 70101, app: "com.microsoft.VSCode", wanted: false, writes: &writes))
        XCTAssertFalse(requestTree(pid: 70102, app: "com.todesktop.230313mzl4w4u92", wanted: false, writes: &writes))
        XCTAssertEqual(writes, [])
    }

    func testEachEditorProcessGetsOneTreeRequestWhileTheSettingIsOn() {
        var writes: [pid_t] = []
        XCTAssertTrue(requestTree(pid: 70201, app: "com.microsoft.VSCode", wanted: true, writes: &writes))
        XCTAssertFalse(requestTree(pid: 70201, app: "com.microsoft.VSCode", wanted: true, writes: &writes))
        XCTAssertTrue(requestTree(pid: 70202, app: "com.todesktop.230313mzl4w4u92", wanted: true, writes: &writes))
        XCTAssertEqual(writes, [70201, 70202])
    }

    func testEditorTerminalWithoutItsSurfaceIsHiddenAsASplit() {
        let window = CGRect(x: 0, y: 0, width: 1720, height: 1000)
        for app in Self.electronApps {
            let result = place(#"{"cols":229,"rows":53,"col":6,"row":40,"cellPxW":7,"cellPxH":17,"pane":true}"#, in: app, window: window)
            XCTAssertNil(result.placement)
            XCTAssertTrue(result.split)
        }
    }

    func testEditorTerminalWithItsSurfaceIsPlacedInTheSurface() {
        let screen = CGRect(x: 48, y: 70, width: 1653, height: 908)
        let result = place(#"{"cols":229,"rows":53,"col":6,"row":40,"cellPxW":7,"cellPxH":17,"pane":true}"#, in: "com.microsoft.VSCode",
                           surface: screen, window: CGRect(x: 0, y: 0, width: 1720, height: 1000))
        XCTAssertEqual(result.placement?.source, "ax")
        XCTAssertEqual(result.placement?.x, 48 + 6 * 7)
        XCTAssertEqual(result.placement?.yTop, 70 + 40 * 17)
    }

    func testQuarterPaneWithoutCellSizeIsNotPlacedFromTheWindow() {
        let result = fit(#"{"cols":106,"rows":29,"col":6,"row":5,"pane":true}"#, base: CGRect(x: 0, y: 0, width: 1720, height: 1000))
        XCTAssertNil(result.placement)
    }

    func testKittyHalfWidthSplitWithAWindowWideSurfaceIsHidden() {
        let result = place(#"{"cols":74,"rows":48,"col":5,"row":10,"cellPxW":16,"cellPxH":32,"pane":true}"#, in: "net.kovidgoyal.kitty",
                           surface: CGRect(x: 0, y: 53, width: 1200, height: 800), window: CGRect(x: 0, y: 25, width: 1200, height: 828))
        XCTAssertNil(result.placement)
        XCTAssertTrue(result.split)
    }

    func testKittyQuarterPaneWithAWindowWideSurfaceIsHidden() {
        let result = place(#"{"cols":75,"rows":25,"col":5,"row":10,"cellPxW":16,"cellPxH":32,"pane":true}"#, in: "net.kovidgoyal.kitty",
                           surface: CGRect(x: 0, y: 53, width: 1200, height: 800), window: CGRect(x: 0, y: 25, width: 1200, height: 828))
        XCTAssertNil(result.placement)
        XCTAssertTrue(result.split)
    }

    func testKittyWithOnePaneIsPlacedInTheWindowWideSurface() {
        let result = place(#"{"cols":150,"rows":50,"col":5,"row":10,"cellPxW":16,"cellPxH":32,"pane":true}"#, in: "net.kovidgoyal.kitty",
                           surface: CGRect(x: 0, y: 53, width: 1200, height: 800), window: CGRect(x: 0, y: 25, width: 1200, height: 828))
        XCTAssertEqual(result.placement?.source, "ax")
        XCTAssertEqual(result.placement?.x, 5 * 8)
        XCTAssertEqual(result.placement?.yTop, 53 + 10 * 16)
    }

    func testBottomPaneOfAnITermSplitStillUsesItsSurface() {
        let result = place(#"{"cols":120,"rows":20,"col":5,"row":3,"cellPxW":8,"cellPxH":17,"pane":true}"#, in: "com.googlecode.iterm2",
                           surface: CGRect(x: 0, y: 425, width: 960, height: 400), window: CGRect(x: 0, y: 25, width: 960, height: 800))
        XCTAssertEqual(result.placement?.source, "ax")
        XCTAssertEqual(result.placement?.x, 5 * 8)
        XCTAssertEqual(result.placement?.yTop, 425 + 3 * 17)
    }

    private func iTerm(cols: Int, width: CGFloat, tabs: SideTabs?) -> (placement: Placement?, split: Bool) {
        Geometry.place(grid: grid(#"{"cols":\#(cols),"rows":25,"col":9,"row":2,"cellPxW":7,"cellPxH":16,"pane":true}"#),
                       terminal: Terminal(pid: 1, name: nil, bundleId: "com.googlecode.iterm2"), surface: nil,
                       window: CGRect(x: 100, y: 80, width: width, height: 432), scale: 2,
                       bundle: { _ in Self.bundle("com.googlecode.iterm2") }, tabs: { _ in tabs })
    }

    func testITermWithTabsOnTheLeftPlacesTheListAtTheCursor() {
        let tabs = SideTabs(width: 150, left: true, margin: 5)
        XCTAssertEqual(iTerm(cols: 80, width: 720, tabs: tabs).placement?.x, 100 + 155 + 63)
        XCTAssertEqual(iTerm(cols: 193, width: 1512, tabs: tabs).placement?.x, 100 + 155 + 63)
    }

    func testITermWithTabsOnTheRightPlacesTheListAtTheCursor() {
        XCTAssertEqual(iTerm(cols: 80, width: 720, tabs: SideTabs(width: 150, left: false, margin: 5)).placement?.x, 100 + 63)
    }

    func testITermWithItsSideTabsHiddenPlacesTheListAtTheCursor() {
        XCTAssertEqual(iTerm(cols: 80, width: 570, tabs: SideTabs(width: 150, left: true, margin: 5)).placement?.x, 100 + 63)
    }

    func testITermSplitBesideTabsOnTheLeftIsHidden() {
        let result = iTerm(cols: 40, width: 720, tabs: SideTabs(width: 150, left: true, margin: 5))
        XCTAssertNil(result.placement)
        XCTAssertTrue(result.split)
    }

    func testWideWindowWithUnexplainedSpaceBesideTheTextIsHidden() {
        let result = iTerm(cols: 193, width: 1512, tabs: nil)
        XCTAssertNil(result.placement)
        XCTAssertTrue(result.split)
    }

    func testSideTabsAreReadFromTheSettingsOfITermOnly() {
        let left = ["TabViewType": 2.0, "LeftTabBarWidth": 180]
        XCTAssertEqual(TerminalProfile.sideTabs("com.googlecode.iterm2", setting: { left[$0] }), SideTabs(width: 180, left: true, margin: 5))
        XCTAssertEqual(TerminalProfile.sideTabs("com.googlecode.iterm2", setting: { $0 == "TabViewType" ? 3 : nil }), SideTabs(width: 150, left: false, margin: 5))
        XCTAssertNil(TerminalProfile.sideTabs("com.googlecode.iterm2", setting: { _ in nil }))
        XCTAssertNil(TerminalProfile.sideTabs("com.apple.Terminal", setting: { left[$0] }))
    }

    func testWezTermQuarterPaneOnARetinaScreenIsHidden() {
        let result = place(#"{"cols":59,"rows":20,"col":6,"row":2,"cellPxW":16,"cellPxH":32,"pane":true}"#, in: "com.github.wez.wezterm",
                           window: CGRect(x: 100, y: 80, width: 979, height: 684))
        XCTAssertNil(result.placement)
        XCTAssertTrue(result.split)
    }

    func testWezTermPaddingOfOneCellAtTheSidesAndHalfACellAtTheBottomIsCounted() {
        let result = place(#"{"cols":120,"rows":40,"col":6,"row":2,"cellPxW":16,"cellPxH":32,"pane":true}"#, in: "com.github.wez.wezterm",
                           window: CGRect(x: 100, y: 80, width: 979, height: 684))
        XCTAssertEqual(result.placement?.x, 100 + 8 + 6 * 8)
        XCTAssertEqual(result.placement?.yTop, 80 + 28 + 8 + 2 * 16)
    }

    func testMovedWindowWhereThePopupCannotBePlacedHidesIt() {
        var locates: [CGRect?] = []
        let moved = window.offsetBy(dx: 40, dy: 0)
        guard case .hidden = follow((30, moved), locates: &locates) else { return XCTFail("the popup stayed") }
        XCTAssertEqual(locates, [moved])
    }

    func testMovedWindowPlacesThePopupAgainstItsNewFrame() {
        var locates: [CGRect?] = []
        let moved = window.offsetBy(dx: 40, dy: 0)
        let placement = Placement(source: "cg", surface: Rect(moved), cellW: 8, cellH: 21, x: 188, yTop: 164, yBelow: 185)
        guard case .placed(let placed) = follow((30, moved), placement: placement, locates: &locates) else { return XCTFail("not placed") }
        XCTAssertEqual(placed.x, 188)
        XCTAssertEqual(locates, [moved])
        guard case .caret = follow((30, moved), caret: true, placement: placement, locates: &locates) else { return XCTFail("not at the caret") }
        XCTAssertEqual(locates, [moved])
    }

    func testResizedWindowClosesThePopupBecauseTheCursorRowIsNoLongerKnown() {
        var locates: [CGRect?] = []
        let placement = Placement(source: "cg", surface: Rect(window), cellW: 8, cellH: 21, x: 188, yTop: 164, yBelow: 185)
        let taller = CGRect(x: window.minX, y: window.minY, width: window.width, height: window.height + 226)
        guard case .hidden = follow((30, taller), placement: placement, locates: &locates) else { return XCTFail("the popup stayed") }
        XCTAssertEqual(locates, [])
        guard case .caret = follow((30, taller), caret: true, placement: placement, locates: &locates) else { return XCTFail("not at the caret") }
    }

    func testUnchangedOrReplacedWindowIsDecidedWithoutLocatingThePopup() {
        var locates: [CGRect?] = []
        guard case .kept = follow((30, window), locates: &locates) else { return XCTFail("not kept") }
        guard case .hidden = follow((31, window), locates: &locates) else { return XCTFail("not hidden") }
        guard case .hidden = follow(nil, locates: &locates) else { return XCTFail("not hidden") }
        XCTAssertEqual(locates, [])
    }

    private let screenFrame = CGRect(x: 0, y: 0, width: 1920, height: 1243)
    private let dockOnTheLeft = CGRect(x: 84, y: 0, width: 1836, height: 1205)

    func testFullScreenTerminalLetsThePopupUseTheDockArea() {
        let fullScreen = CGRect(x: 0, y: 0, width: 1920, height: 1169)
        let bounds = Geometry.popupBounds(visible: dockOnTheLeft, screen: screenFrame, surface: fullScreen)
        XCTAssertEqual(bounds.minX, 0)
        XCTAssertEqual(bounds.minY, 0)
    }

    func testWindowInsideTheVisibleFrameKeepsIt() {
        let window = CGRect(x: 702, y: 226, width: 580, height: 420)
        XCTAssertEqual(Geometry.popupBounds(visible: dockOnTheLeft, screen: screenFrame, surface: window), dockOnTheLeft)
    }

    func testWindowPartlyOffScreenOnlyAddsTheOnScreenPart() {
        let window = CGRect(x: -200, y: 100, width: 600, height: 400)
        let bounds = Geometry.popupBounds(visible: dockOnTheLeft, screen: screenFrame, surface: window)
        XCTAssertEqual(bounds.minX, 0)
        XCTAssertEqual(bounds.maxX, dockOnTheLeft.maxX)
    }

    func testWindowOnAnotherScreenKeepsTheVisibleFrame() {
        let elsewhere = CGRect(x: 2000, y: 0, width: 800, height: 600)
        XCTAssertEqual(Geometry.popupBounds(visible: dockOnTheLeft, screen: screenFrame, surface: elsewhere), dockOnTheLeft)
    }
}
