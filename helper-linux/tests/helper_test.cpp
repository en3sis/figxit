#include "../src/focus.h"
#include "../src/helper.h"
#include "../src/locator.h"
#include "../src/popup.h"
#include "../src/surface.h"

#include <QDir>
#include <QFile>
#include <QScopeGuard>
#include <QGuiApplication>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QTest>
#include <memory>
#include <unistd.h>

namespace
{

class FakeSurface : public PopupSurface
{
public:
    void place(const QRect &rect, QScreen *) override
    {
        places.append(rect);
        if (changesScreen && placed) placed->hide();
    }
    void show(QWindow *window) override
    {
        if (drawsItself) drawn = true;
        else window->show();
        placed = window;
    }
    void hide(QWindow *window) override
    {
        drawn = false;
        window->hide();
    }
    bool visible(const QWindow *window) const override { return drawsItself ? drawn : window->isVisible(); }
    void redraw() override { ++redraws; }

    QList<QRect> places;
    bool drawsItself = false;
    bool drawn = false;
    bool changesScreen = false;
    QWindow *placed = nullptr;
    int redraws = 0;
};

class FakeLocator : public WindowLocator
{
public:
    bool start() override { return true; }
    std::optional<WindowInfo> active() const override { return current; }
    void follow(bool on) override { following = on; }

    void activate(std::optional<WindowInfo> window)
    {
        current = std::move(window);
        Q_EMIT changed();
    }

    std::optional<WindowInfo> current;
    bool following = false;
};

class FakeFocus : public FocusTracker
{
public:
    std::optional<QRectF> surface(qint64 pid, QPoint) override { return pid == areaPid ? area : std::nullopt; }
    QString focusedId() const override { return focused; }

    void moveTo(const QString &id)
    {
        focused = id;
        Q_EMIT focusChanged();
    }

    std::optional<QRectF> area;
    qint64 areaPid = 0;
    QString focused;
};

const WindowInfo konsole{QStringLiteral("w1"), 42, QStringLiteral("org.kde.konsole"), QRect(0, 0, 800, 600), QString(), 1};

const QByteArray showRequest = R"({"cmd":"show","grid":{"cols":100,"rows":30,"col":10,"row":5,"cellPxW":8,"cellPxH":20,"pane":true},)"
                        R"("items":[{"label":"build"},{"label":"deploy"}],"selected":0})";

struct Parts {
    bool surface = true;
    bool locator = true;
    bool focus = false;
};

struct Rig {
    explicit Rig(Parts parts = {})
    {
        Helper::Backends backends;
        if (parts.surface) {
            auto made = std::make_unique<FakeSurface>();
            surface = made.get();
            backends.surface = std::move(made);
        }
        if (parts.locator) {
            auto made = std::make_unique<FakeLocator>();
            locator = made.get();
            backends.locator = std::move(made);
        }
        if (parts.focus) {
            auto made = std::make_unique<FakeFocus>();
            focus = made.get();
            backends.focus = std::move(made);
        }
        helper = std::make_unique<Helper>(&window, std::move(backends));
        hidden = std::make_unique<QSignalSpy>(helper.get(), &Helper::hidden);
    }

    QJsonObject send(const QByteArray &line) { return QJsonDocument::fromJson(helper->handle(line)).object(); }

    ListWindow window;
    FakeSurface *surface = nullptr;
    FakeLocator *locator = nullptr;
    FakeFocus *focus = nullptr;
    std::unique_ptr<Helper> helper;
    std::unique_ptr<QSignalSpy> hidden;
};

bool ok(const QJsonObject &reply)
{
    return reply.value(QLatin1String("ok")).toBool();
}

QString error(const QJsonObject &reply)
{
    return reply.value(QLatin1String("error")).toString();
}

const QByteArray selectRequest = R"({"cmd":"select","selected":1})";

}

class HelperTest : public QObject
{
    Q_OBJECT

private Q_SLOTS:
    void listOpensUnderTheCursorInTheActiveWindow()
    {
        Rig rig;
        rig.locator->current = konsole;
        QVERIFY(ok(rig.send(showRequest)));
        QCOMPARE(rig.surface->places.size(), 1);
        QCOMPARE(rig.surface->places.at(0).topLeft(), QPoint(80, 126));
        QVERIFY(rig.window.isVisible());
        QCOMPARE(rig.hidden->count(), 0);
    }

    void geometryKeepsOnlyMeasurementsAfterThePopupCloses()
    {
        Rig rig;
        rig.locator->current = konsole;
        QVERIFY(rig.send(R"({"cmd":"geometry"})").isEmpty());
        QVERIFY(ok(rig.send(showRequest)));
        rig.send(R"({"cmd":"hide"})");
        const auto report = rig.send(R"({"cmd":"geometry"})");
        QCOMPARE(report["terminal"].toString(), konsole.appId);
        QCOMPARE(report["cols"].toInt(), 100);
        QCOMPARE(report["popupY"].toInt(), 126);
        QCOMPARE(report["gap"].toInt(), 6);
        QVERIFY(!QJsonDocument(report).toJson().contains("deploy"));
    }

    void listFollowsGhosttyWindowPadding()
    {
        QTemporaryDir dir;
        QVERIFY(QDir(dir.path()).mkdir("ghostty"));
        QFile config(dir.filePath("ghostty/config"));
        QVERIFY(config.open(QIODevice::WriteOnly));
        config.write("window-padding-x = 8\nwindow-padding-y = 12\n");
        config.flush();
        const QByteArray previous = qgetenv("XDG_CONFIG_HOME");
        qputenv("XDG_CONFIG_HOME", dir.path().toUtf8());
        const auto restore = qScopeGuard([&] {
            if (previous.isNull()) qunsetenv("XDG_CONFIG_HOME");
            else qputenv("XDG_CONFIG_HOME", previous);
        });

        Rig rig({.focus = true});
        rig.locator->current = konsole;
        rig.locator->current->appId = "com.mitchellh.ghostty";
        rig.locator->current->client = QRect(0, 0, 824, 642);
        QVERIFY(ok(rig.send(showRequest)));
        QCOMPARE(rig.surface->places.last().topLeft(), QPoint(90, 142));
        QByteArray explicitZero = showRequest;
        explicitZero.replace(R"("pane":true)", R"("padX":0,"padY":0,"pane":true)");
        QVERIFY(ok(rig.send(explicitZero)));
        QCOMPARE(rig.surface->places.last().topLeft(), QPoint(80, 126));
        QByteArray tmux = showRequest;
        tmux.replace(R"("pane":true)", R"("pane":false)");
        QVERIFY(ok(rig.send(tmux)));
        QCOMPARE(rig.surface->places.last().topLeft(), QPoint(90, 142));
        rig.locator->current->client.setWidth(1648);
        QCOMPARE(error(rig.send(showRequest)), QStringLiteral("split pane"));
        rig.focus->areaPid = konsole.pid;
        rig.focus->area = QRectF(20, 10, 824, 642);
        QVERIFY(ok(rig.send(showRequest)));
        QCOMPARE(rig.surface->places.last().topLeft(), QPoint(110, 152));
        rig.focus->area.reset();
        rig.locator->current->client.setWidth(824);
        config.write("window-padding-balance = true\n");
        config.flush();
        QVERIFY(ok(rig.send(showRequest)));
        QCOMPARE(rig.surface->places.last().topLeft(), QPoint(92, 140));
        config.write("window-padding-balance = equal\n");
        config.close();
        QVERIFY(ok(rig.send(showRequest)));
        QCOMPARE(rig.surface->places.last().topLeft(), QPoint(92, 147));
        QVERIFY(config.remove());
        QVERIFY(ok(rig.send(showRequest)));
        QCOMPARE(rig.surface->places.last().topLeft(), QPoint(82, 128));
        config.setFileName(dir.filePath("ghostty/config.ghostty"));
        QVERIFY(config.open(QIODevice::WriteOnly));
        config.write("window-padding-x = 0\nwindow-padding-y = 0\n");
        config.close();
        QVERIFY(ok(rig.send(showRequest)));
        QCOMPARE(rig.surface->places.last().topLeft(), QPoint(80, 126));
    }

    void listFillsHalfTheTerminalAndKeepsTheSelectedRow()
    {
        ListWindow list;
        Placement placement;
        placement.cellH = 17;
        placement.yTop = 100;
        placement.yBelow = 117;
        Rows rows;
        for (int at = 0; at < 40; ++at) rows.items.append(Item{QStringLiteral("row%1").arg(at), {}, {}, {}, {}, {}});
        rows.total = 40;
        const QRect screen(0, 0, 1728, 1015);
        QCOMPARE(list.fitting(rows, placement, 50, screen).items.size(), 13);
        QCOMPARE(list.fitting(rows, placement, 20, screen).items.size(), 8);

        rows.selected = 39;
        const Rows last = list.fitting(rows, placement, 50, screen);
        QCOMPARE(last.items.last().label, QStringLiteral("row39"));
        QCOMPARE(last.first, 27);
        QCOMPARE(last.selected, 12);

        rows.selected = 0;
        rows.fixed = true;
        QCOMPARE(list.fitting(rows, placement, 20, screen).items.size(), 30);

        rows.fixed = false;
        placement.yTop = 700;
        placement.yBelow = 717;
        QCOMPARE(list.fitting(rows, placement, 80, screen).items.size(), 9);
    }

    void theListLeavesRoomForTheActionAtTheEndOfTheRow()
    {
        ListWindow list;
        Rows rows;
        rows.items = parseItems(R"([{"label":"deploy-production-now","detail":"Deploy everything to production"}])");
        const int plain = list.sizeFor(rows, list.columnFor(rows)).width();
        rows.items = parseItems(R"([{"label":"deploy-production-now","detail":"Deploy everything to production","action":"↵ insert"}])");
        QCOMPARE(rows.items.first().action, QStringLiteral("↵ insert"));
        QVERIFY(list.sizeFor(rows, list.columnFor(rows)).width() > plain + 30);
    }

    void engineHearsWhichListWasShownAndWhichClosed()
    {
        Rig rig;
        QSignalSpy shown(rig.helper.get(), &Helper::shown);
        QByteArray request = showRequest;
        request.replace(R"("cmd":"show")", R"("cmd":"show","id":7)");
        rig.send(request);
        QCOMPARE(shown.count(), 0);
        QCOMPARE(rig.hidden->takeFirst().at(0).toInt(), 7);

        rig.locator->current = konsole;
        QVERIFY(ok(rig.send(request)));
        const QList<QVariant> event = shown.takeFirst();
        QCOMPARE(event.at(0).toInt(), 7);
        QCOMPARE(event.at(1).toInt(), 0);
        QVERIFY(event.at(2).toInt() > 0);
        rig.locator->activate(std::nullopt);
        QCOMPARE(rig.hidden->takeFirst().at(0).toInt(), 7);
    }

    void listStaysClosedWhileAnotherAppIsInFront()
    {
        Rig rig;
        WindowInfo terminal = konsole;
        terminal.pid = getppid();
        WindowInfo browser = konsole;
        browser.id = QStringLiteral("w2");
        browser.pid = 1 << 23;
        QByteArray request = showRequest;
        request.replace(R"("cmd":"show")", R"("cmd":"show","id":9,"pid":)" + QByteArray::number(getpid()));

        rig.locator->activate(browser);
        QVERIFY(ok(rig.send(request)));
        rig.locator->activate(terminal);
        rig.hidden->clear();
        QVERIFY(ok(rig.send(request)));
        rig.locator->activate(browser);
        rig.hidden->clear();
        QCOMPARE(error(rig.send(request)), QStringLiteral("terminal not in front"));
        QCOMPARE(rig.hidden->takeFirst().at(0).toInt(), 9);
        QVERIFY(!rig.window.isVisible());
    }

    void gridOutOfRangeIsRefusedAndClosesTheList()
    {
        Rig rig;
        rig.locator->current = konsole;
        QVERIFY(ok(rig.send(showRequest)));
        QByteArray request = showRequest;
        request.replace(R"("cmd":"show")", R"("cmd":"show","id":8)").replace(R"("cols":100)", R"("cols":0)");
        QCOMPARE(error(rig.send(request)), QStringLiteral("bad request"));
        QCOMPARE(rig.hidden->takeFirst().at(0).toInt(), 8);
        QVERIFY(!rig.window.isVisible());
    }

    void surfaceThatDrawsTheListNeverShowsTheWindow()
    {
        Rig rig;
        rig.surface->drawsItself = true;
        rig.locator->current = konsole;
        QVERIFY(ok(rig.send(showRequest)));
        QVERIFY(rig.surface->drawn);
        QVERIFY(!rig.window.isVisible());
        QVERIFY(ok(rig.send(selectRequest)));
        QCOMPARE(rig.surface->redraws, 1);
        QVERIFY(ok(rig.send(R"({"cmd":"hide"})")));
        QVERIFY(!rig.surface->drawn);
    }

    void noActiveWindowOpensNothing()
    {
        Rig rig;
        const QJsonObject reply = rig.send(showRequest);
        QVERIFY(!ok(reply));
        QCOMPARE(error(reply), QStringLiteral("no terminal window"));
        QVERIFY(rig.surface->places.isEmpty());
        QCOMPARE(rig.hidden->count(), 1);
    }

    void withoutLocatorTheListOpensAtTheFixedPlace()
    {
        qunsetenv("FIGXIT_POPUP_AT");
        Rig rig({.locator = false});
        QVERIFY(ok(rig.send(showRequest)));
        QCOMPARE(rig.surface->places.at(0).topLeft(), QPoint(80, 80));
    }

    void withoutSurfaceTheListCannotOpen()
    {
        Rig rig({.surface = false});
        rig.locator->current = konsole;
        const QJsonObject reply = rig.send(showRequest);
        QCOMPARE(error(reply), QStringLiteral("no way to place the list on this desktop"));
        QCOMPARE(rig.hidden->count(), 1);
        QCOMPARE(rig.send(R"({"cmd":"probe"})").value(QLatin1String("placeable")).toBool(), false);
    }

    void movedWindowPlacesTheListAgain()
    {
        Rig rig;
        rig.locator->current = konsole;
        QVERIFY(ok(rig.send(showRequest)));
        WindowInfo moved = konsole;
        moved.client.translate(10, 20);
        rig.locator->activate(moved);
        QCOMPARE(rig.surface->places.size(), 2);
        QCOMPARE(rig.surface->places.at(1).topLeft(), QPoint(90, 146));
        QCOMPARE(rig.hidden->count(), 0);
    }

    void theWindowIsFollowedOnlyWhileTheListIsOpen()
    {
        Rig rig;
        rig.locator->current = konsole;
        QVERIFY(ok(rig.send(showRequest)));
        QVERIFY(rig.locator->following);
        QVERIFY(ok(rig.send(R"({"cmd":"hide"})")));
        QVERIFY(!rig.locator->following);
        QVERIFY(ok(rig.send(showRequest)));
        rig.locator->activate(std::nullopt);
        QVERIFY(!rig.locator->following);
    }

    void aResizedWindowClosesTheListUntilTheNextKey()
    {
        Rig rig;
        rig.locator->current = konsole;
        QVERIFY(ok(rig.send(showRequest)));
        WindowInfo taller = konsole;
        taller.client.setHeight(640);
        rig.locator->activate(taller);
        QVERIFY(!rig.window.isVisible());
        QCOMPARE(rig.hidden->count(), 1);
        QByteArray next = showRequest;
        next.replace(R"("rows":30)", R"("rows":32)");
        QVERIFY(ok(rig.send(next)));
        QVERIFY(rig.window.isVisible());
    }

    void listStaysOpenWhenItsWindowMovesToAnotherScreen()
    {
        Rig rig;
        rig.locator->current = konsole;
        QVERIFY(ok(rig.send(showRequest)));
        rig.surface->changesScreen = true;
        WindowInfo moved = konsole;
        moved.client.translate(2000, 0);
        rig.locator->activate(moved);
        QVERIFY(rig.window.isVisible());
        QCOMPARE(rig.hidden->count(), 0);
    }

    void listClosesWhenTheEngineThatOpenedItGoesAway()
    {
        Rig rig;
        rig.locator->current = konsole;
        QVERIFY(ok(QJsonDocument::fromJson(rig.helper->handle(showRequest, 1)).object()));
        rig.helper->closed(2);
        QVERIFY(rig.window.isVisible());
        rig.helper->closed(1);
        QVERIFY(!rig.window.isVisible());
    }

    void typedLettersStayMarkedInACutName()
    {
        const QString cut = QStringLiteral("feat") + QChar(0x2026) + QStringLiteral("end");
        QCOMPARE(shownHits(QStringLiteral("feature-weekend"), cut, {0, 1, 5, 14}), QSet<int>({0, 1, 7}));
        QCOMPARE(shownHits(QStringLiteral("build"), QStringLiteral("build"), {0, 4}), QSet<int>({0, 4}));
    }

    void noteAddsAFooterThatStaysWhenTheWindowMoves()
    {
        Rig rig;
        rig.locator->current = konsole;
        QVERIFY(ok(rig.send(showRequest)));
        const int plain = rig.surface->places.at(0).height();
        QByteArray noted = showRequest;
        noted.replace(R"("selected":0})", R"("selected":0,"note":"nest is not installed"})");
        QVERIFY(ok(rig.send(noted)));
        QVERIFY(rig.surface->places.at(1).height() > plain);
        WindowInfo moved = konsole;
        moved.client.translate(10, 20);
        rig.locator->activate(moved);
        QCOMPARE(rig.surface->places.at(2).height(), rig.surface->places.at(1).height());
    }

    void aListWithMoreRowsThanItShowsHasAPosition()
    {
        Rig rig;
        rig.locator->current = konsole;
        QVERIFY(ok(rig.send(showRequest)));
        QByteArray more = showRequest;
        more.replace(R"("selected":0})", R"("selected":0,"first":0,"total":40})");
        QVERIFY(ok(rig.send(more)));
        QVERIFY(rig.surface->places.at(1).height() > rig.surface->places.at(0).height());
    }

    void aLongNameStaysInsideTheList()
    {
        Rig rig;
        rig.locator->current = konsole;
        QByteArray request = showRequest;
        request.replace("deploy", QByteArray("long-branch-").repeated(20));
        QVERIFY(ok(rig.send(request)));
        QVERIFY(rig.surface->places.at(0).width() <= ListWindow::maxWidth);
    }

    void compactListIsSmallerWhenItOpens()
    {
        QTemporaryDir dir;
        Preferences preferences({dir.filePath(QStringLiteral("config"))});
        Rig rig;
        rig.helper->setPreferences(&preferences);
        rig.locator->current = konsole;
        QVERIFY(ok(rig.send(showRequest)));
        const QSize regular = rig.surface->places.at(0).size();
        rig.send(R"({"cmd":"hide"})");
        QFile conf(dir.filePath(QStringLiteral("config")));
        QVERIFY(conf.open(QIODevice::WriteOnly));
        conf.write("compact = on\n");
        conf.close();
        QVERIFY(ok(rig.send(showRequest)));
        const QSize compact = rig.surface->places.at(1).size();
        QVERIFY(compact.height() < regular.height());
        QVERIFY(compact.width() <= regular.width());
    }

    void anotherActiveWindowClosesTheList()
    {
        Rig rig;
        rig.locator->current = konsole;
        QVERIFY(ok(rig.send(showRequest)));
        WindowInfo browser = konsole;
        browser.id = QStringLiteral("w2");
        browser.pid = 7;
        rig.locator->activate(browser);
        QCOMPARE(rig.hidden->count(), 1);
        QVERIFY(!rig.window.isVisible());
        QCOMPARE(error(rig.send(selectRequest)), QStringLiteral("nothing shown"));
    }

    void focusMovingInsideTheAppClosesTheList()
    {
        Rig rig({.focus = true});
        rig.locator->current = konsole;
        rig.focus->area = QRectF(100, 300, 600, 300);
        rig.focus->areaPid = konsole.pid;
        rig.focus->focused = QStringLiteral("terminal");
        QVERIFY(ok(rig.send(showRequest)));
        QVERIFY(ok(rig.send(selectRequest)));

        rig.focus->moveTo(QStringLiteral("editor"));
        QCOMPARE(rig.hidden->count(), 1);
        QVERIFY(!rig.window.isVisible());
        QCOMPARE(error(rig.send(selectRequest)), QStringLiteral("nothing shown"));
    }

    void focusMovingWithoutAnAreaKeepsTheList()
    {
        Rig rig({.focus = true});
        rig.locator->current = konsole;
        rig.focus->focused = QStringLiteral("somewhere");
        QVERIFY(ok(rig.send(showRequest)));
        rig.focus->moveTo(QStringLiteral("elsewhere"));
        QCOMPARE(rig.hidden->count(), 0);
        QVERIFY(ok(rig.send(selectRequest)));
    }

    void hideFromTheEngineIsNotReportedBack()
    {
        Rig rig;
        rig.locator->current = konsole;
        QVERIFY(ok(rig.send(showRequest)));
        QVERIFY(ok(rig.send(R"({"cmd":"hide"})")));
        QVERIFY(!rig.window.isVisible());
        QCOMPARE(rig.hidden->count(), 0);
    }

    void probeTellsWhetherAtSpiIsOnAndWhereTheListWouldOpen()
    {
        Rig rig;
        rig.locator->current = konsole;
        const QJsonObject reply = rig.send(R"({"cmd":"probe","grid":{"cols":100,"rows":30,"col":10,"row":5,"cellPxW":8,"cellPxH":20,"pane":true}})");
        QCOMPARE(reply.value(QLatin1String("axTrusted")).toBool(), false);
        QCOMPARE(reply.value(QLatin1String("app")).toString(), konsole.appId);
        QCOMPARE(reply.value(QLatin1String("placement")).toObject().value(QLatin1String("x")).toDouble(), 80);
        QCOMPARE(reply.value(QLatin1String("split")).toBool(), false);

        Rig withFocus({.focus = true});
        QCOMPARE(withFocus.send(R"({"cmd":"probe"})").value(QLatin1String("axTrusted")).toBool(), true);
    }

    void quitHidesTheListAndAsksToQuit()
    {
        Rig rig;
        rig.locator->current = konsole;
        QSignalSpy quit(rig.helper.get(), &Helper::quitRequested);
        QVERIFY(ok(rig.send(showRequest)));
        QVERIFY(ok(rig.send(R"({"cmd":"quit"})")));
        QCOMPARE(quit.count(), 1);
        QVERIFY(!rig.window.isVisible());
    }

    void badRequestsAreAnswered()
    {
        Rig rig;
        QCOMPARE(error(rig.send("not json")), QStringLiteral("bad request"));
        QCOMPARE(error(rig.send(R"({"cmd":"show"})")), QStringLiteral("show needs grid and items"));
        QCOMPARE(error(rig.send(R"({"cmd":"dance"})")), QStringLiteral("unknown cmd"));
    }
};

int main(int argc, char **argv)
{
    qputenv("QT_QPA_PLATFORM", "offscreen");
    QGuiApplication app(argc, argv);
    HelperTest test;
    return QTest::qExec(&test, argc, argv);
}

#include "helper_test.moc"
