import AppKit
let folder = URL(fileURLWithPath: "build/Prediction.iconset")
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
for size in [16,32,128,256,512] {
    for scale in [1,2] {
        let pixels = size * scale
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
            samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)!
        let transform = NSAffineTransform()
        transform.scale(by: CGFloat(pixels) / 1024)
        transform.concat()
        let tile = NSBezierPath(roundedRect: NSRect(x: 92,y: 92,width: 840,height: 840), xRadius: 190, yRadius: 190)
        let navy = NSColor(srgbRed: 0.06,green: 0.11,blue: 0.23,alpha: 1)
        let ocean = NSColor(srgbRed: 0.1,green: 0.29,blue: 0.48,alpha: 1)
        NSGradient(starting: navy, ending: ocean)!.draw(in: tile,angle: 65)
        let mark = NSBezierPath()
        mark.move(to: NSPoint(x: 278,y: 650))
        mark.line(to: NSPoint(x: 432,y: 501))
        mark.line(to: NSPoint(x: 278,y: 352))
        mark.move(to: NSPoint(x: 506,y: 352))
        mark.line(to: NSPoint(x: 741,y: 352))
        mark.lineWidth = 74
        mark.lineCapStyle = .round
        mark.lineJoinStyle = .round
        NSColor.white.setStroke()
        mark.stroke()
        let star = NSBezierPath()
        star.move(to: NSPoint(x: 653,y: 822))
        for i in 0..<4 {
            let a = CGFloat(i+1) * .pi / 2
            star.curve(to: NSPoint(x: 653+170*sin(a),y: 652+170*cos(a)), controlPoint1: NSPoint(x: 653-28*cos(a),y: 652+28*sin(a)), controlPoint2: NSPoint(x: 653+28*sin(a),y: 652+28*cos(a)))
        }
        NSColor(srgbRed: 0.42,green: 1,blue: 0.8,alpha: 1).setFill()
        star.fill()
        NSGraphicsContext.current = nil
        let name = "icon_\(size)x\(size)" + (scale == 2 ? "@2x" : "") + ".png"
        try rep.representation(using: .png, properties: [:])!.write(to: folder.appendingPathComponent(name))
    }
}
