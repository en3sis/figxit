#pragma once

#include <QString>
#include <memory>

class FocusTracker;
class ListWindow;
class PopupSurface;
class WindowLocator;

std::unique_ptr<WindowLocator> startLocator(const QString &name);

std::unique_ptr<PopupSurface> makeSurface(ListWindow *window);

std::unique_ptr<FocusTracker> startFocus();
