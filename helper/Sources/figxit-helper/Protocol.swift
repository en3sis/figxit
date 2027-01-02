import Foundation

struct Grid: Decodable {
    let cols: Int
    let rows: Int
    let col: Int
    let row: Int
    let cellPxW: Double?
    let cellPxH: Double?
    var padX: Double?
    var padY: Double?
    var balance: String?
    let pane: Bool?
    let right: Bool?

    static func valid(_ grid: Grid) -> Bool {
        (1...10_000).contains(grid.cols) && (1...10_000).contains(grid.rows)
            && (0...grid.cols).contains(grid.col) && (0...grid.rows).contains(grid.row)
            && [grid.cellPxW, grid.cellPxH, grid.padX, grid.padY].allSatisfy { $0.map { $0.isFinite && $0 >= 0 } ?? true }
    }
}

extension Grid {
    private enum CodingKeys: CodingKey {
        case cols, rows, col, row, cellPxW, cellPxH, padX, padY, balance, pane, right
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        cols = try values.decode(Int.self, forKey: .cols)
        rows = try values.decode(Int.self, forKey: .rows)
        col = try values.decode(Int.self, forKey: .col)
        row = try values.decode(Int.self, forKey: .row)
        cellPxW = try values.decodeIfPresent(Double.self, forKey: .cellPxW)
        cellPxH = try values.decodeIfPresent(Double.self, forKey: .cellPxH)
        padX = try values.decodeIfPresent(Double.self, forKey: .padX)
        padY = try values.decodeIfPresent(Double.self, forKey: .padY)
        balance = try values.decodeIfPresent(String.self, forKey: .balance)
        pane = try values.decodeIfPresent(Bool.self, forKey: .pane)
        right = try values.decodeIfPresent(Bool.self, forKey: .right)
        guard Grid.valid(self) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "The grid is out of range."))
        }
    }
}

struct Item: Decodable {
    let label: String
    let detail: String?
    let icon: String?
    let tint: String?
    let group: String?
    let hits: [Int]?
    var action: String? = nil
}

struct Request: Decodable {
    let cmd: String
    let id: Int?
    let pid: Int?
    let client: Int?
    let grid: Grid?
    let items: [Item]?
    let longest: String?
    let note: String?
    let selected: Int?
    let first: Int?
    let fixed: Bool?
    let total: Int?
    let caret: Int?
}

struct RequestID: Decodable {
    let id: Int?
}

struct PopupEvent: Encodable {
    let event: String
    let id: Int
    var dropped: Int?
    var rows: Int?
}

struct CaretReply: Decodable {
    let id: Int
    let bundle: String
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

struct Rect: Encodable {
    let x: Double
    let y: Double
    let w: Double
    let h: Double

    init(_ r: CGRect) {
        x = Double(r.minX)
        y = Double(r.minY)
        w = Double(r.width)
        h = Double(r.height)
    }
}

struct AXNode: Encodable {
    let depth: Int
    let role: String
    let frame: Rect?
}

struct Placement: Encodable {
    let source: String
    let surface: Rect
    let cellW: Double
    let cellH: Double
    let x: Double
    let yTop: Double
    let yBelow: Double
    var scale: Double? = nil
    var balance: String? = nil
}

struct PopupGeometry: Encodable {
    let terminal: String
    let desktop = "macOS"
    let cols, rows: Int
    let source, balance: String
    let cellWidth, cellHeight, insetX, insetY, popupX, popupY, gap: Double
    let scale: Double?

    init(terminal: Terminal, grid: Grid, placement p: Placement, popup: CGRect) {
        self.terminal = terminal.bundleId ?? terminal.name ?? "unknown"
        cols = grid.cols
        rows = grid.rows
        source = p.source
        balance = p.balance ?? "off"
        scale = p.scale
        cellWidth = p.cellW
        cellHeight = p.cellH
        insetX = p.x - p.surface.x - Double(grid.col) * p.cellW
        insetY = p.yTop - p.surface.y - Double(grid.row) * p.cellH
        popupX = popup.minX
        popupY = popup.minY
        gap = max(popup.minY - p.yBelow, p.yTop - popup.maxY)
    }
}

struct ProbeReply: Encodable {
    let app: String?
    let bundleId: String?
    let axTrusted: Bool
    let scale: Double
    let cgWindow: Rect?
    let axWindow: Rect?
    let axFocused: AXNode?
    let axTree: [AXNode]
    let placement: Placement?
    let split: Bool?
}

struct StatusReply: Encodable {
    let ok: Bool
    let error: String?
    let placement: Placement?
}
