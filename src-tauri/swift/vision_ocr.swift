import Foundation
import Vision
import ImageIO

let inputData = FileHandle.standardInput.readDataToEndOfFile()
guard !inputData.isEmpty else {
    fputs("Empty image input\n", stderr)
    exit(1)
}

guard let source = CGImageSourceCreateWithData(inputData as CFData, nil),
      let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    fputs("Failed to decode image data\n", stderr)
    exit(1)
}

var results: [[String: Any]] = []
var visionError: Error?

let request = VNRecognizeTextRequest { req, err in
    if let err = err {
        visionError = err
        return
    }
    guard let observations = req.results as? [VNRecognizedTextObservation] else { return }
    for obs in observations {
        guard let candidate = obs.topCandidates(1).first else { continue }
        let trimmed = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { continue }
        let box = obs.boundingBox
        // Vision boundingBox uses bottom-left normalized [0..1]; convert to top-left normalized [x0, y0, x1, y1]
        let x0 = max(0.0, min(1.0, Double(box.origin.x)))
        let y0 = max(0.0, min(1.0, Double(1.0 - box.origin.y - box.size.height)))
        let x1 = max(0.0, min(1.0, Double(box.origin.x + box.size.width)))
        let y1 = max(0.0, min(1.0, Double(1.0 - box.origin.y)))
        results.append([
            "text": trimmed,
            "confidence": Double(candidate.confidence),
            "bbox": [x0, y0, x1, y1]
        ])
    }
}

request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
request.recognitionLanguages = ["ko-KR", "en-US"]

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
do {
    try handler.perform([request])
} catch {
    fputs("Vision perform failed: \(error.localizedDescription)\n", stderr)
    exit(2)
}

if let err = visionError {
    fputs("Vision callback error: \(err.localizedDescription)\n", stderr)
    exit(2)
}

// Sort top-to-bottom, then left-to-right for predictable reading order
results.sort { a, b in
    let ab = (a["bbox"] as? [Double]) ?? [0, 0, 0, 0]
    let bb = (b["bbox"] as? [Double]) ?? [0, 0, 0, 0]
    if abs(ab[1] - bb[1]) > 0.015 {
        return ab[1] < bb[1]
    }
    return ab[0] < bb[0]
}

do {
    let jsonData = try JSONSerialization.data(withJSONObject: results, options: [])
    FileHandle.standardOutput.write(jsonData)
} catch {
    fputs("JSON encode failed: \(error.localizedDescription)\n", stderr)
    exit(3)
}
