#include "../src/icons.h"

#include <QDirIterator>
#include <QFile>
#include <QGuiApplication>
#include <QRegularExpression>
#include <QSet>
#include <QTest>

static const QString root = QStringLiteral(FIGXIT_ROOT);

static QSet<QRgb> colors(const QImage &image)
{
    QSet<QRgb> found;
    for (int y = 0; y < image.height(); ++y)
        for (int x = 0; x < image.width(); ++x)
            if (qAlpha(image.pixel(x, y)) == 255) found.insert(image.pixel(x, y));
    return found;
}

class IconsTest : public QObject
{
    Q_OBJECT

private Q_SLOTS:
    void everySymbolTheEngineSendsHasALinuxIcon()
    {
        const QRegularExpression symbol(QStringLiteral(R"(sf:([a-z0-9.]+))"));
        QStringList missing;
        int seen = 0;
        QDirIterator files(root + QStringLiteral("/engine/src"), {QStringLiteral("*.ts")}, QDir::Files, QDirIterator::Subdirectories);
        while (files.hasNext()) {
            QFile file(files.next());
            QVERIFY(file.open(QIODevice::ReadOnly));
            auto matches = symbol.globalMatch(QString::fromUtf8(file.readAll()));
            while (matches.hasNext()) {
                const QString name = matches.next().captured(1);
                ++seen;
                if (!QFile::exists(iconFile(root + QStringLiteral("/helper-linux/icons"), QStringLiteral("sf:") + name)) && !missing.contains(name))
                    missing.append(name);
            }
        }
        QVERIFY(seen > 0);
        QVERIFY2(missing.isEmpty(), qPrintable(QStringLiteral("no icon in helper-linux/icons/sf for: ") + missing.join(QStringLiteral(", "))));
    }

    void namesMapToTheAppIconFolders()
    {
        QCOMPARE(iconFile(QStringLiteral("/app/icons"), QStringLiteral("sf:folder.fill")), QStringLiteral("/app/icons/sf/folder.fill.svg"));
        QCOMPARE(iconFile(QStringLiteral("/app/icons"), QStringLiteral("brand:git")), QStringLiteral("/app/icons/git.svg"));
        QVERIFY(iconFile(QStringLiteral("/app/icons"), QStringLiteral("folder")).isEmpty());
    }

    void glyphIsWhiteOnDarkTilesAndBlackOnLightOnes()
    {
        const QString folder = root + QStringLiteral("/helper-linux/icons/sf/folder.fill.svg");
        const QImage light = iconGlyph(folder, wantsDarkGlyph(QColor(0x3A, 0x3A, 0x3C)), 2);
        QCOMPARE(light.size(), QSize(26, 26));
        QCOMPARE(colors(light), QSet<QRgb>{qRgb(255, 255, 255)});

        const QImage dark = iconGlyph(folder, wantsDarkGlyph(QColor(0xF7, 0xDF, 0x1E)), 2);
        QCOMPARE(colors(dark).size(), 0);
        QVERIFY(qAlpha(dark.pixel(13, 16)) > 200 && qRed(dark.pixel(13, 16)) < 10);
    }

    void brandLogosRenderAndMissingFilesGiveNoGlyph()
    {
        QVERIFY(!iconGlyph(root + QStringLiteral("/helper/Resources/icons/git.svg"), false, 1).isNull());
        QVERIFY(iconGlyph(root + QStringLiteral("/helper/Resources/icons/no-such-brand.svg"), false, 1).isNull());
        QVERIFY(iconGlyph(QString(), false, 1).isNull());
    }
};

int main(int argc, char **argv)
{
    qputenv("QT_QPA_PLATFORM", "offscreen");
    QGuiApplication app(argc, argv);
    IconsTest test;
    return QTest::qExec(&test, argc, argv);
}

#include "icons_test.moc"
