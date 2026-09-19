#if os(macOS)
import AppKit
import SwiftUI

/// NSTextView keeps normal text-editing behaviour.  Only Command-click is
/// reserved for a wiki link, matching the convention used by desktop editors.
struct LinkAwareTextEditor: NSViewRepresentable {
    @Binding var text: String
    let openLink: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let scrollView = NSScrollView()
        scrollView.hasVerticalScroller = true
        scrollView.drawsBackground = false

        let textView = WikiLinkTextView()
        textView.delegate = context.coordinator
        textView.onOpenLink = openLink
        textView.string = text
        textView.isRichText = false
        textView.usesFindBar = true
        textView.allowsUndo = true
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.font = .monospacedSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)
        textView.textContainerInset = NSSize(width: 4, height: 6)
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.autoresizingMask = [.width]
        textView.textContainer?.widthTracksTextView = true
        scrollView.documentView = textView
        textView.applyWikiLinkAppearance()
        return scrollView
    }

    func updateNSView(_ scrollView: NSScrollView, context: Context) {
        guard let textView = scrollView.documentView as? WikiLinkTextView else { return }
        textView.onOpenLink = openLink
        if textView.string != text {
            textView.string = text
            textView.applyWikiLinkAppearance()
        }
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: LinkAwareTextEditor
        init(_ parent: LinkAwareTextEditor) { self.parent = parent }
        func textDidChange(_ notification: Notification) {
            guard let textView = notification.object as? NSTextView else { return }
            parent.text = textView.string
            (textView as? WikiLinkTextView)?.applyWikiLinkAppearance()
        }
    }
}

private final class WikiLinkTextView: NSTextView {
    var onOpenLink: ((String) -> Void)?
    private var trackingArea: NSTrackingArea?
    private var hoveredRange: NSRange?

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        // NSTextView does not request move events by default.  Without this,
        // Command-hover works only after an unrelated click in some windows.
        window?.acceptsMouseMovedEvents = true
    }

    override func updateTrackingAreas() {
        if let trackingArea { removeTrackingArea(trackingArea) }
        let area = NSTrackingArea(
            rect: .zero,
            options: [.activeInKeyWindow, .inVisibleRect, .mouseMoved, .mouseEnteredAndExited],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        trackingArea = area
        super.updateTrackingAreas()
    }

    override func mouseMoved(with event: NSEvent) {
        updateWikiLinkHover(location: convert(event.locationInWindow, from: nil), modifiers: event.modifierFlags)
        super.mouseMoved(with: event)
    }

    override func mouseEntered(with event: NSEvent) {
        updateWikiLinkHover(location: convert(event.locationInWindow, from: nil), modifiers: event.modifierFlags)
        super.mouseEntered(with: event)
    }

    override func mouseExited(with event: NSEvent) {
        clearWikiLinkHover()
        super.mouseExited(with: event)
    }

    override func flagsChanged(with event: NSEvent) {
        let locationInWindow = window?.mouseLocationOutsideOfEventStream ?? .zero
        updateWikiLinkHover(location: convert(locationInWindow, from: nil), modifiers: event.modifierFlags)
        super.flagsChanged(with: event)
    }

    override func mouseDown(with event: NSEvent) {
        if event.modifierFlags.contains(.command) {
            let location = convert(event.locationInWindow, from: nil)
            let character = characterIndexForInsertion(at: location)
            if let title = WikiLinkTarget.title(in: string, at: character) {
                onOpenLink?(title)
                return
            }
        }
        super.mouseDown(with: event)
    }

    /// Keep wiki links discoverable in source editing, then add the stronger
    /// background affordance only while Command-hovering.
    func applyWikiLinkAppearance() {
        let all = NSRange(string.startIndex..., in: string)
        layoutManager?.removeTemporaryAttribute(.foregroundColor, forCharacterRange: all)
        layoutManager?.removeTemporaryAttribute(.underlineStyle, forCharacterRange: all)
        layoutManager?.removeTemporaryAttribute(.backgroundColor, forCharacterRange: all)
        let matches = WikiLinkTarget.matches(in: string)
        for match in matches {
            layoutManager?.addTemporaryAttribute(.foregroundColor, value: NSColor.linkColor, forCharacterRange: match.range)
        }
        if let hoveredRange, matches.contains(where: { $0.range == hoveredRange }) {
            layoutManager?.addTemporaryAttribute(.foregroundColor, value: NSColor.controlAccentColor, forCharacterRange: hoveredRange)
            layoutManager?.addTemporaryAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, forCharacterRange: hoveredRange)
            layoutManager?.addTemporaryAttribute(.backgroundColor, value: NSColor.controlAccentColor.withAlphaComponent(0.16), forCharacterRange: hoveredRange)
        } else {
            self.hoveredRange = nil
            toolTip = nil
        }
    }

    private func updateWikiLinkHover(location: NSPoint, modifiers: NSEvent.ModifierFlags) {
        guard modifiers.contains(.command) else {
            clearWikiLinkHover()
            return
        }
        let character = characterIndexForInsertion(at: location)
        guard let match = WikiLinkTarget.match(in: string, at: character) else {
            clearWikiLinkHover()
            return
        }
        guard hoveredRange != match.range else { return }
        clearWikiLinkHover()
        hoveredRange = match.range
        layoutManager?.addTemporaryAttribute(.foregroundColor, value: NSColor.controlAccentColor, forCharacterRange: match.range)
        layoutManager?.addTemporaryAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, forCharacterRange: match.range)
        layoutManager?.addTemporaryAttribute(.backgroundColor, value: NSColor.controlAccentColor.withAlphaComponent(0.16), forCharacterRange: match.range)
        toolTip = "⌘-클릭하여 ‘\(match.title)’ 노트 열기"
        NSCursor.pointingHand.set()
    }

    private func clearWikiLinkHover() {
        guard let hoveredRange else { return }
        layoutManager?.removeTemporaryAttribute(.foregroundColor, forCharacterRange: hoveredRange)
        layoutManager?.removeTemporaryAttribute(.underlineStyle, forCharacterRange: hoveredRange)
        layoutManager?.removeTemporaryAttribute(.backgroundColor, forCharacterRange: hoveredRange)
        self.hoveredRange = nil
        applyWikiLinkAppearance()
        toolTip = nil
    }
}

private enum WikiLinkTarget {
    struct Match {
        let range: NSRange
        let title: String
    }

    static func title(in text: String, at index: Int) -> String? {
        match(in: text, at: index)?.title
    }

    static func match(in text: String, at index: Int) -> Match? {
        matches(in: text).first { NSLocationInRange(index, $0.range) }
    }

    static func matches(in text: String) -> [Match] {
        let range = NSRange(text.startIndex..., in: text)
        let regex = try! NSRegularExpression(pattern: #"\[\[([^\]|]+)(?:\|[^\]]+)?\]\]"#)
        return regex.matches(in: text, range: range).compactMap { match in
            guard let titleRange = Range(match.range(at: 1), in: text) else { return nil }
            return Match(range: match.range, title: String(text[titleRange]).trimmingCharacters(in: .whitespacesAndNewlines))
        }
    }
}
#endif
