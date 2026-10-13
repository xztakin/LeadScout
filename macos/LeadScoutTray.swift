// LeadScout menu bar icon: shows whether the app and its scanning bot are running, opens the
// dashboard, and starts/stops the bot and the background service.
// Built and installed by `npm run service:install` (scripts/macos-service.mjs).
import AppKit

let env = ProcessInfo.processInfo.environment
let baseURL = env["LEADSCOUT_URL"] ?? "http://localhost:3000"
let serviceLabel = env["LEADSCOUT_SERVICE_LABEL"] ?? "com.leadscout.server"
let servicePlist = env["LEADSCOUT_SERVICE_PLIST"] ?? ""
let logFile = env["LEADSCOUT_LOG_FILE"] ?? ""
let domain = "gui/\(getuid())"

struct Status {
    var reachable = false
    var botRunning = false
    var scanning = false
    var nextRunAt: Date? = nil
    var newLeads = 0
}

/// The menu bar icon: a crosshair ("scout") with a small status dot at its top-right corner and
/// the number of new leads as a pink badge at its bottom-right corner. Drawn on demand so the crosshair follows the
/// menu bar's light/dark appearance while the dot and pill keep their colors.
let pink = NSColor(srgbRed: 0.93, green: 0.29, blue: 0.55, alpha: 1)

func trayIcon(dot: NSColor, count: Int) -> NSImage {
    let height: CGFloat = 18
    let config = NSImage.SymbolConfiguration(pointSize: 14, weight: .regular)
    let symbol = NSImage(systemSymbolName: "scope", accessibilityDescription: "LeadScout")?.withSymbolConfiguration(config)
    let glyphSize = symbol?.size ?? NSSize(width: 16, height: 16)

    let label = NSAttributedString(string: "\(count)", attributes: [
        .font: NSFont.monospacedDigitSystemFont(ofSize: 6.2, weight: .bold),
        .foregroundColor: NSColor.white,
    ])
    // The dot and the badge are the same size, stacked in one column at the crosshair's right edge.
    let badge: CGFloat = 7
    let pillHeight = badge
    let pillWidth = count > 0 ? max(pillHeight, label.size().width + 3) : 0
    // The badge hangs over the crosshair's corner; widen the image just enough to fit it.
    let width = max(1 + glyphSize.width + 4, 1 + glyphSize.width - 3.5 + pillWidth + 1)

    let image = NSImage(size: NSSize(width: width, height: height), flipped: false) { _ in
        let glyph = NSRect(x: 1, y: (height - glyphSize.height) / 2, width: glyphSize.width, height: glyphSize.height)
        if let symbol {
            let tinted = NSImage(size: glyphSize, flipped: false) { rect in
                symbol.draw(in: rect)
                NSColor.labelColor.set()
                rect.fill(using: .sourceAtop)
                return true
            }
            tinted.draw(in: glyph)
        }
        // Status dot, cut out of the crosshair so it reads as a badge.
        let dotRect = NSRect(x: glyph.maxX - 3.5, y: height - badge - 1, width: badge, height: badge)
        NSGraphicsContext.current?.compositingOperation = .clear
        NSBezierPath(ovalIn: dotRect.insetBy(dx: -1.5, dy: -1.5)).fill()
        NSGraphicsContext.current?.compositingOperation = .sourceOver
        dot.setFill()
        NSBezierPath(ovalIn: dotRect).fill()

        if count > 0 {
            let pill = NSRect(x: glyph.maxX - 3.5, y: 1, width: pillWidth, height: pillHeight)
            NSGraphicsContext.current?.compositingOperation = .clear
            NSBezierPath(roundedRect: pill.insetBy(dx: -1.5, dy: -1.5), xRadius: pillHeight / 2 + 1.5, yRadius: pillHeight / 2 + 1.5).fill()
            NSGraphicsContext.current?.compositingOperation = .sourceOver
            pink.setFill()
            NSBezierPath(roundedRect: pill, xRadius: pillHeight / 2, yRadius: pillHeight / 2).fill()
            label.draw(at: NSPoint(x: pill.midX - label.size().width / 2, y: pill.midY - label.size().height / 2))
        }
        return true
    }
    image.isTemplate = false
    return image
}

final class TrayController: NSObject, NSMenuDelegate {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    let menu = NSMenu()
    var status = Status()
    var timer: Timer?

    override init() {
        super.init()
        item.button?.imagePosition = .imageLeading
        menu.delegate = self
        item.menu = menu
        refresh()
        timer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in self?.refresh() }
    }

    // Rebuild the menu each time it opens, with fresh status.
    func menuNeedsUpdate(_ menu: NSMenu) {
        refresh()
        rebuild()
    }

    func rebuild() {
        menu.removeAllItems()
        let line: String
        if !status.reachable {
            line = "LeadScout: not running"
        } else if status.scanning {
            line = "LeadScout: scanning now…"
        } else if status.botRunning {
            let next = status.nextRunAt.map { " · next scan " + DateFormatter.localizedString(from: $0, dateStyle: .none, timeStyle: .short) } ?? ""
            line = "LeadScout: bot on\(next)"
        } else {
            line = "LeadScout: running · bot off"
        }
        let leads = status.newLeads > 0 ? " · \(status.newLeads) new lead\(status.newLeads == 1 ? "" : "s")" : ""
        let header = NSMenuItem(title: line + leads, action: nil, keyEquivalent: "")
        header.isEnabled = false
        menu.addItem(header)
        menu.addItem(.separator())

        add("Open Dashboard", #selector(openDashboard), "d", enabled: status.reachable)
        add("Open Audit", #selector(openAudit), "", enabled: status.reachable)
        menu.addItem(.separator())
        if status.reachable {
            if status.botRunning {
                add("Stop Scanning Bot", #selector(stopBot), "")
            } else {
                add("Start Scanning Bot", #selector(startBot), "")
            }
            add("Restart LeadScout", #selector(restartService), "")
            add("Stop LeadScout", #selector(stopService), "")
        } else {
            add("Start LeadScout", #selector(startService), "")
        }
        add("Show Log", #selector(showLog), "l", enabled: !logFile.isEmpty)
        menu.addItem(.separator())
        add("Quit Menu Bar Icon", #selector(quit), "q")
    }

    func add(_ title: String, _ action: Selector, _ key: String, enabled: Bool = true) {
        let entry = NSMenuItem(title: title, action: action, keyEquivalent: key)
        entry.target = self
        entry.isEnabled = enabled
        menu.addItem(entry)
    }

    /// Reads the bot's status from the app. Waits up to 2s so an open menu shows current state.
    func refresh() {
        guard let url = URL(string: baseURL + "/api/scan/scheduler") else { return }
        var request = URLRequest(url: url, timeoutInterval: 2)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        let done = DispatchSemaphore(value: 0)
        var next = Status()
        URLSession.shared.dataTask(with: request) { data, response, _ in
            defer { done.signal() }
            guard let http = response as? HTTPURLResponse else { return }
            next.reachable = true // 401 (dashboard password) still means it's running
            guard http.statusCode == 200, let data,
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            next.botRunning = json["running"] as? Bool ?? false
            next.scanning = json["scanning"] as? Bool ?? false
            if let iso = json["nextRunAt"] as? String {
                let parser = ISO8601DateFormatter()
                parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                next.nextRunAt = parser.date(from: iso)
            }
        }.resume()
        _ = done.wait(timeout: .now() + 2.5)
        if next.reachable { next.newLeads = countNewLeads() }
        status = next
        updateIcon()
    }

    /// New leads waiting on the dashboard (same filter as its default view).
    func countNewLeads() -> Int {
        guard let url = URL(string: baseURL + "/api/leads?status=new&legitimateOnly=true") else { return 0 }
        let done = DispatchSemaphore(value: 0)
        var count = 0
        URLSession.shared.dataTask(with: URLRequest(url: url, timeoutInterval: 2)) { data, _, _ in
            defer { done.signal() }
            if let data, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let leads = json["leads"] as? [Any] { count = leads.count }
        }.resume()
        _ = done.wait(timeout: .now() + 2.5)
        return count
    }

    func updateIcon() {
        let dot: NSColor = !status.reachable ? .systemRed : status.scanning ? .systemBlue : status.botRunning ? .systemGreen : .systemGray
        item.button?.image = trayIcon(dot: dot, count: status.newLeads)
        let state = !status.reachable ? "not running" : status.scanning ? "scanning" : status.botRunning ? "bot on" : "bot off"
        item.button?.toolTip = "LeadScout: \(state)" + (status.newLeads > 0 ? ", \(status.newLeads) new lead(s)" : "")
    }

    @objc func openDashboard() { NSWorkspace.shared.open(URL(string: baseURL)!) }
    @objc func openAudit() { NSWorkspace.shared.open(URL(string: baseURL + "/audit")!) }

    @objc func startBot() { setBot(true) }
    @objc func stopBot() { setBot(false) }
    func setBot(_ running: Bool) {
        var request = URLRequest(url: URL(string: baseURL + "/api/scan/scheduler")!)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["running": running])
        URLSession.shared.dataTask(with: request) { [weak self] _, _, _ in
            DispatchQueue.main.async { self?.refresh() }
        }.resume()
    }

    // The service is a launchd job: unloading stops it (until the next login), loading starts it.
    @objc func startService() { launchctl(["bootstrap", domain, servicePlist]) }
    @objc func stopService() { launchctl(["bootout", "\(domain)/\(serviceLabel)"]) }
    @objc func restartService() { launchctl(["kickstart", "-k", "\(domain)/\(serviceLabel)"]) }
    func launchctl(_ args: [String]) {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        task.arguments = args
        try? task.run()
        task.waitUntilExit()
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.refresh() }
    }

    @objc func showLog() {
        NSWorkspace.shared.open([URL(fileURLWithPath: logFile)],
                                withApplicationAt: URL(fileURLWithPath: "/System/Applications/Utilities/Console.app"),
                                configuration: NSWorkspace.OpenConfiguration())
    }

    @objc func quit() { NSApp.terminate(nil) }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory) // menu bar only, no Dock icon
let controller = TrayController()
app.run()
