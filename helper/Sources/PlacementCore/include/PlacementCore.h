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
} TerminalSurface;

typedef enum { PaddingFixed, PaddingBalanced, PaddingEqual } PaddingMode;
typedef enum { TabsNone, TabsLeft, TabsRight } TabPosition;

typedef struct {
    bool devicePixels, allowEstimatedPane;
    double paddingX, paddingY, paddingCols, paddingRows;
    PaddingMode paddingMode;
    double spareAbove, titlebar, maxSpareWidth;
    TabPosition tabs;
    double tabWidth, margin, scrollbar;
} PlacementPolicy;

typedef enum { CursorUnavailable, CursorPlaced, CursorSplit } CursorStatus;

typedef struct {
    CursorStatus status;
    double cellWidth, cellHeight, x, yTop, yBelow;
} CursorFit;

double figxitCellSize(double pixels, double scale, double estimate);
CursorFit figxitFit(TerminalGrid grid, TerminalSurface surface, PlacementPolicy policy);

#ifdef __cplusplus
}
#endif
