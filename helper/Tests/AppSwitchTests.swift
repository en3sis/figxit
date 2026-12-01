import XCTest
@testable import figxit_helper

final class AppSwitchTests: XCTestCase {
    func testAnotherAppHidesThePopupAndItsTerminalComingBackDrawsNothing() {
        let terminal: pid_t = 501
        XCTAssertTrue(AppDelegate.hidesPopup(shown: terminal, activated: 777))
        XCTAssertTrue(AppDelegate.hidesPopup(shown: terminal, activated: nil))
        // The hide forgets the popup, so the terminal coming back finds nothing to draw.
        XCTAssertFalse(AppDelegate.hidesPopup(shown: nil, activated: terminal))
        XCTAssertFalse(AppDelegate.hidesPopup(shown: terminal, activated: terminal))
    }
}
