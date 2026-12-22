#include "../src/hyprland.h"
#include "../src/terminals.h"
#include "../src/theme.h"

#include <QCoreApplication>
#include <QFileInfo>
#include <QTest>

class HyprlandTest : public QObject
{
    Q_OBJECT

private Q_SLOTS:
    void gnomeColorsFollowTheAccentAndStayReadable()
    {
        const QPalette blue = adwaitaPalette(false);
        QCOMPARE(blue.color(QPalette::Window), QColor(Qt::white));
        QCOMPARE(blue.color(QPalette::HighlightedText), QColor(Qt::white));
        const QPalette yellow = adwaitaPalette(false, QColor(0xFFCC00));
        QCOMPARE(yellow.color(QPalette::Highlight), QColor(0xFFCC00));
        QCOMPARE(yellow.color(QPalette::HighlightedText), QColor(Qt::black));
        QCOMPARE(highlightInk(yellow), yellow.color(QPalette::WindowText));
    }

    void activeWindowTakesOutputAndScaleFromItsMonitor()
    {
        const QByteArray window = R"({"address": "0xb7b756262150", "mapped": true, "hidden": false, "visible": true, "at": [12, 44], "size": [1704, 1061],
            "workspace": {"address": "1", "id": 1, "type": "normal", "name": "1"}, "floating": false, "monitor": 1, "class": "foot",
            "title": "en3sis@vm:~", "pid": 3941, "xwayland": false, "fullscreen": 0})";
        const QByteArray monitors = R"([{"id": 0, "name": "Virtual-1", "width": 3456, "height": 2234, "x": 0, "y": 0, "reserved": [0, 32, 0, 0], "scale": 2},
            {"id": 1, "name": "DP-2", "x": 1728, "y": 0, "scale": 1.25}])";
        const std::optional<WindowInfo> info = Hyprland::windowFrom(window, monitors);
        QVERIFY(info);
        QCOMPARE(info->id, QStringLiteral("0xb7b756262150"));
        QCOMPARE(info->pid, 3941);
        QCOMPARE(info->appId, QStringLiteral("foot"));
        QCOMPARE(info->client, QRect(12, 44, 1704, 1061));
        QCOMPARE(info->output, QStringLiteral("DP-2"));
        QCOMPARE(info->scale, 1.25);
    }

    void noWindowWhenNothingIsFocused()
    {
        QVERIFY(!Hyprland::windowFrom("{}", "[]"));
        QVERIFY(!Hyprland::windowFrom("", "[]"));
    }

    void titleChangesDoNotMoveWindows()
    {
        QVERIFY(Hyprland::movesWindows("activewindowv2>>5a1"));
        QVERIFY(Hyprland::movesWindows("changefloatingmode>>5a1,1"));
        QVERIFY(!Hyprland::movesWindows("windowtitlev2>>5a1,~/src"));
        QVERIFY(!Hyprland::movesWindows("openlayer>>figxit"));
    }

    void omarchyThemeColorsThePopup()
    {
        const std::optional<QPalette> palette = paletteFromOmarchyColors(QStringLiteral("mode = \"dark\"\n\naccent = \"#7aa2f7\"\nselection = \"#292e42\"\n\n"
                                                                                     "background = \"#1a1b26\"\ndark_background = \"#13141c\"\n\nforeground = \"#a9b1d6\"\n"));
        QVERIFY(palette);
        QCOMPARE(palette->color(QPalette::Window), QColor(0x1a1b26));
        QCOMPARE(palette->color(QPalette::WindowText), QColor(0xa9b1d6));
        QCOMPARE(palette->color(QPalette::Highlight), QColor(0x7aa2f7));
        QCOMPARE(palette->color(QPalette::HighlightedText), QColor(0x1a1b26));
        QVERIFY(!paletteFromOmarchyColors(QStringLiteral("accent = \"#7aa2f7\"\n")));
    }

    void aTerminalUnderAnotherWindowNameIsKnownByItsProgram()
    {
        QCOMPARE(terminalProfile(QStringLiteral("org.omarchy.terminal"), QStringLiteral("foot")).spareAbove, 0);
        QCOMPARE(terminalProfile(QStringLiteral("kitty"), QStringLiteral("python3")).spareAbove, 0.5);
        QCOMPARE(terminalProfile(QStringLiteral("org.omarchy.terminal"), QStringLiteral("other")).spareAbove, 1);
        QCOMPARE(programOf(QCoreApplication::applicationPid()), QFileInfo(QCoreApplication::applicationFilePath()).fileName());
    }

    void terminalPaddingComesFromEachTerminalsConfig()
    {
        QCOMPARE(footPadding(QStringLiteral("[main]\nfont=JetBrainsMono:size=9\npad=14x10\n\n[colors]\npad=1x1\n")), QPointF(14, 10));
        QCOMPARE(footPadding(QStringLiteral("[main]\n# pad=0x0 center\n")), QPointF());
        QCOMPARE(alacrittyPadding(QStringLiteral("[window]\npadding.x = 14\npadding.y = 10\n[font.offset]\nx = 1\n")), QPointF(14, 10));
        QCOMPARE(alacrittyPadding(QStringLiteral("[window]\npadding = { x = 6, y = 8 }\n")), QPointF(6, 8));
        QCOMPARE(kittyPadding(QStringLiteral("window_padding_width 15\n")), QPointF(20, 20));
        QCOMPARE(kittyPadding(QStringLiteral("window_padding_width 3 6\n")), QPointF(8, 4));
        QCOMPARE(ghosttyPadding(QStringLiteral("window-padding-x = 14\nwindow-padding-y = 12\n")), QPointF(14, 12));
    }
};

QTEST_GUILESS_MAIN(HyprlandTest)
#include "hyprland_test.moc"
