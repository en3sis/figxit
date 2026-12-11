#include "settingswindow.h"

#include <QFrame>
#include <QHBoxLayout>
#include <QMessageBox>
#include <QPainter>
#include <QSvgRenderer>
#include <QVBoxLayout>

SettingsWindow::SettingsWindow(Preferences *preferences, QString engine, bool accessibility)
    : m_preferences(preferences)
    , m_engine(std::move(engine))
{
    setWindowTitle(QStringLiteral("Settings"));
    setWindowIcon(appIcon());
    setFixedWidth(560);

    auto *page = new QVBoxLayout(this);
    page->setContentsMargins(24, 20, 24, 20);
    page->setSpacing(6);

    m_theme.addItems({QStringLiteral("System"), QStringLiteral("Light"), QStringLiteral("Dark")});
    m_access.setText(accessibility ? QStringLiteral("On") : QStringLiteral("Off"));

    row(section(QStringLiteral("Keys"), page), QStringLiteral("Enter runs the highlighted row"),
        QStringLiteral("When off, Enter inserts the row and a second Enter runs the line."), &m_enter);
    QVBoxLayout *look = section(QStringLiteral("Appearance"), page);
    row(look, QStringLiteral("Popup theme"), QStringLiteral("System follows your desktop's color scheme."), &m_theme);
    row(look, QStringLiteral("Compact popup"), QStringLiteral("Shorter rows and smaller text, so the popup covers less of the terminal."), &m_compact);
    row(section(QStringLiteral("Permissions"), page), QStringLiteral("Accessibility (AT-SPI)"),
        accessibility ? QStringLiteral("The popup finds the terminal in VS Code and other editors.")
                      : QStringLiteral("Needed for the terminal in VS Code. See helper-linux/README.md."),
        &m_access);
    QVBoxLayout *app = section(QStringLiteral("App"), page);
    row(app, QStringLiteral("Show in system tray"), QStringLiteral("Run figxit open to show the tray icon again."), &m_tray);
    row(app, QStringLiteral("Start at login"), QStringLiteral("Start Figxit when you log in."), &m_login);
    row(app, QStringLiteral("Check for updates automatically"), QStringLiteral("Once a day. Figxit asks before it installs an update."), &m_updates);

    connect(&m_enter, &QCheckBox::toggled, this, [this](bool on) { m_preferences->setEnterRuns(on); });
    connect(&m_theme, &QComboBox::currentIndexChanged, this, [this](int index) {
        m_preferences->setTheme(index == 1 ? Theme::Light : index == 2 ? Theme::Dark : Theme::System);
    });
    connect(&m_compact, &QCheckBox::toggled, this, [this](bool on) { m_preferences->setCompact(on); });
    connect(&m_updates, &QCheckBox::toggled, this, [this](bool on) { m_preferences->setChecksUpdates(on); });
    connect(&m_tray, &QCheckBox::toggled, this, [this](bool on) {
        m_preferences->setTray(on);
        Q_EMIT trayChanged(on);
    });
    connect(&m_login, &QCheckBox::toggled, this, [this](bool on) {
        if (m_preferences->setStartsAtLogin(on, m_engine)) return;
        QMessageBox::warning(this, QStringLiteral("Figxit"), QStringLiteral("Start at login could not be changed."));
        reload();
    });
    reload();
}

void SettingsWindow::reload()
{
    const QSignalBlocker enter(m_enter), theme(m_theme), compact(m_compact), tray(m_tray), login(m_login), updates(m_updates);
    m_enter.setChecked(m_preferences->enterRuns());
    m_theme.setCurrentIndex(m_preferences->theme() == Theme::Light ? 1 : m_preferences->theme() == Theme::Dark ? 2 : 0);
    m_compact.setChecked(m_preferences->compact());
    m_tray.setChecked(m_preferences->tray());
    m_login.setChecked(m_preferences->startsAtLogin());
    m_updates.setChecked(m_preferences->checksUpdates());
}

QVBoxLayout *SettingsWindow::section(const QString &title, QVBoxLayout *page)
{
    auto *heading = new QLabel(title, this);
    QFont font = heading->font();
    font.setBold(true);
    heading->setFont(font);
    heading->setContentsMargins(4, page->count() == 0 ? 0 : 12, 0, 2);
    page->addWidget(heading);
    auto *card = new QFrame(this);
    card->setFrameShape(QFrame::StyledPanel);
    card->setAutoFillBackground(true);
    card->setBackgroundRole(QPalette::Base);
    auto *rows = new QVBoxLayout(card);
    rows->setContentsMargins(14, 4, 14, 4);
    rows->setSpacing(0);
    page->addWidget(card);
    return rows;
}

void SettingsWindow::row(QVBoxLayout *card, const QString &title, const QString &detail, QWidget *control)
{
    if (card->count() > 0) {
        auto *line = new QWidget(this);
        line->setFixedHeight(1);
        line->setAutoFillBackground(true);
        QPalette palette = line->palette();
        QColor color = palette.color(QPalette::WindowText);
        color.setAlphaF(0.1);
        palette.setColor(QPalette::Window, color);
        line->setPalette(palette);
        card->addWidget(line);
    }
    auto *name = new QLabel(title, this);
    auto *note = new QLabel(detail, this);
    note->setWordWrap(true);
    QFont small = note->font();
    small.setPointSizeF(small.pointSizeF() * 0.9);
    note->setFont(small);
    note->setForegroundRole(QPalette::PlaceholderText);
    auto *words = new QVBoxLayout;
    words->setSpacing(2);
    words->addWidget(name);
    words->addWidget(note);
    auto *line = new QHBoxLayout;
    line->setContentsMargins(0, 8, 0, 8);
    line->setSpacing(16);
    line->addLayout(words, 1);
    line->addWidget(control, 0, Qt::AlignVCenter);
    card->addLayout(line);
}

QIcon SettingsWindow::appIcon()
{
    QSvgRenderer svg(QStringLiteral(":/figxit.svg"));
    QIcon icon;
    for (int side : {16, 32, 48, 64, 128, 256}) {
        QPixmap pixmap(side, side);
        pixmap.fill(Qt::transparent);
        QPainter painter(&pixmap);
        svg.render(&painter);
        painter.end();
        icon.addPixmap(pixmap);
    }
    return icon;
}
