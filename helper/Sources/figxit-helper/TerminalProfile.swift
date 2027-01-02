import Foundation
import PlacementCore

struct SideTabs: Equatable {
    let width: CGFloat
    let left: Bool
    let margin: CGFloat
}

enum TerminalProfile {
    static let assumedTitlebar: CGFloat = 28
    private static let iTerm = "com.googlecode.iterm2"
    static func policy(for bundleID: String, grid: Grid, ghostty: Ghostty, tabs: SideTabs?) -> PlacementPolicy {
        let grid = bundleID == Ghostty.bundleID ? ghostty.padded(grid) : grid
        var policy = PlacementPolicy()
        policy.titlebar = assumedTitlebar
        policy.spareAbove = 1
        policy.maxSpareWidth = 100
        policy.paddingX = grid.padX ?? 0
        policy.paddingY = grid.padY ?? 0
        if grid.balance == "equal" { policy.paddingMode = PaddingEqual }
        if grid.balance == "true" { policy.paddingMode = PaddingBalanced }
        switch bundleID {
        case "com.github.wez.wezterm":
            policy.devicePixels = true
            policy.paddingCols = 1
            policy.paddingRows = 0.5
        case Ghostty.bundleID, "net.kovidgoyal.kitty":
            policy.devicePixels = true
        default: break
        }
        if let tabs {
            policy.tabs = tabs.left ? TabsLeft : TabsRight
            policy.tabWidth = tabs.width
            policy.margin = tabs.margin
            policy.scrollbar = 17
        }
        return policy
    }

    static func iTermSetting(_ key: String) -> Double? {
        (CFPreferencesCopyAppValue(key as CFString, iTerm as CFString) as? NSNumber)?.doubleValue
    }

    static func sideTabs(_ bundleId: String, setting: (String) -> Double? = iTermSetting) -> SideTabs? {
        guard bundleId == iTerm, let position = setting("TabViewType"), position == 2 || position == 3 else { return nil }
        return SideTabs(width: CGFloat(setting("LeftTabBarWidth") ?? 150).rounded(), left: position == 2, margin: CGFloat(setting("TerminalMargin") ?? 5))
    }
}
