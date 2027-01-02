#pragma once

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    int cols, rows, col, row;
    double cellWidth, cellHeight;
    bool pane, right;
} TerminalGrid;

typedef struct {
    double width, height, scale;
    bool focused;
    bool devicePixels, allowEstimatedPane;
    double paddingX, paddingY, paddingCols, paddingRows;
    double spareAbove, titlebar, maxSpareWidth;
    bool balanced, equal;
    bool sideTabs, tabsLeft;
    double tabWidth, margin, scrollbar;
} TerminalSurface;

typedef struct {
    bool placed, split;
    double cellWidth, cellHeight, x, yTop, yBelow;
} CursorFit;

double figxitCellSize(double pixels, double scale, double estimate);
CursorFit figxitFit(TerminalGrid grid, TerminalSurface surface);

#ifdef __cplusplus
}
#endif
