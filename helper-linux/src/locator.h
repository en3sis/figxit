#pragma once

#include <QJsonDocument>
#include <QJsonObject>
#include <QObject>
#include <QRect>
#include <QString>
#include <cmath>
#include <optional>

struct WindowInfo {
    QString id;
    qint64 pid = 0;
    QString appId;
    QRect client;
    QString output;
    qreal scale = 0;

    bool operator==(const WindowInfo &) const = default;
};

inline std::optional<WindowInfo> windowFromJson(const QString &json)
{
    const QJsonObject object = QJsonDocument::fromJson(json.toUtf8()).object();
    if (object.isEmpty()) return std::nullopt;
    WindowInfo info;
    info.id = object.value(QLatin1String("id")).toString();
    info.pid = object.value(QLatin1String("pid")).toInteger();
    info.appId = object.value(QLatin1String("appId")).toString();
    info.client = QRect(std::lround(object.value(QLatin1String("x")).toDouble()), std::lround(object.value(QLatin1String("y")).toDouble()),
                        std::lround(object.value(QLatin1String("width")).toDouble()), std::lround(object.value(QLatin1String("height")).toDouble()));
    info.output = object.value(QLatin1String("output")).toString();
    info.scale = object.value(QLatin1String("scale")).toDouble();
    return info;
}

class WindowLocator : public QObject
{
    Q_OBJECT

public:
    using QObject::QObject;

    virtual bool start() = 0;
    virtual std::optional<WindowInfo> active() const = 0;
    virtual void follow(bool) {}

Q_SIGNALS:
    void changed();
};
