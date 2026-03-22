#!/usr/bin/env python3
"""
Capture screenshots of each display, only showing visible (on-screen) windows.
Uses macOS Core Graphics API via Quartz for accurate capture at full Retina resolution.
Saves each display as a JPEG file, resized to a target width for readability.

Usage: python3 screenshot.py [output_dir] [max_width] [quality] [crop]
  output_dir: Directory for output files (default: /tmp/az-avatar-screenshots)
  max_width:  Max width in pixels for each image (default: 1200)
  quality:    JPEG quality 0.0-1.0 (default: 0.7)
  crop:       Optional crop region as "x,y,w,h" in pixels (applied after resize)

Output files: display-0.jpg, display-1.jpg, etc.
Prints JSON with file paths and display info to stdout.
"""

import sys
import os
import json
import Quartz
from CoreFoundation import CFURLCreateWithFileSystemPath, kCFAllocatorDefault, kCFURLPOSIXPathStyle


def capture_display(display_id, output_path, max_width=1200, quality=0.7, crop=None):
    """Capture a single display showing only visible windows."""
    bounds = Quartz.CGDisplayBounds(display_id)
    
    # Capture only on-screen (visible) windows
    image = Quartz.CGWindowListCreateImage(
        bounds,
        Quartz.kCGWindowListOptionOnScreenOnly,
        Quartz.kCGNullWindowID,
        Quartz.kCGWindowImageDefault
    )
    
    if image is None:
        return None
    
    width = Quartz.CGImageGetWidth(image)
    height = Quartz.CGImageGetHeight(image)
    
    # Resize if needed
    if width > max_width:
        scale = max_width / width
        new_width = max_width
        new_height = int(height * scale)
        
        color_space = Quartz.CGColorSpaceCreateDeviceRGB()
        context = Quartz.CGBitmapContextCreate(
            None, new_width, new_height, 8, new_width * 4,
            color_space, Quartz.kCGImageAlphaPremultipliedFirst
        )
        
        if context:
            Quartz.CGContextSetInterpolationQuality(context, Quartz.kCGInterpolationHigh)
            Quartz.CGContextDrawImage(context, Quartz.CGRectMake(0, 0, new_width, new_height), image)
            image = Quartz.CGBitmapContextCreateImage(context)
            width = new_width
            height = new_height
    
    # Crop if requested (after resize)
    if crop:
        cx, cy, cw, ch = crop
        # Clamp to image bounds
        cx = max(0, min(cx, width - 1))
        cy = max(0, min(cy, height - 1))
        cw = min(cw, width - cx)
        ch = min(ch, height - cy)
        # CGImage origin is bottom-left, so flip Y
        flipped_y = height - cy - ch
        crop_rect = Quartz.CGRectMake(cx, flipped_y, cw, ch)
        cropped = Quartz.CGImageCreateWithImageInRect(image, crop_rect)
        if cropped:
            image = cropped
            width = cw
            height = ch
    
    # Save as JPEG
    url = CFURLCreateWithFileSystemPath(kCFAllocatorDefault, output_path, kCFURLPOSIXPathStyle, False)
    dest = Quartz.CGImageDestinationCreateWithURL(url, "public.jpeg", 1, None)
    if dest:
        props = {Quartz.kCGImageDestinationLossyCompressionQuality: quality}
        Quartz.CGImageDestinationAddImage(dest, image, props)
        Quartz.CGImageDestinationFinalize(dest)
    
    return {"width": width, "height": height, "path": output_path}


def main():
    output_dir = sys.argv[1] if len(sys.argv) > 1 else "/tmp/az-avatar-screenshots"
    max_width = int(sys.argv[2]) if len(sys.argv) > 2 else 1200
    quality = float(sys.argv[3]) if len(sys.argv) > 3 else 0.7
    
    # Parse optional crop: "x,y,w,h"
    crop = None
    if len(sys.argv) > 4 and sys.argv[4] != "none":
        parts = sys.argv[4].split(",")
        if len(parts) == 4:
            crop = (int(parts[0]), int(parts[1]), int(parts[2]), int(parts[3]))
    
    os.makedirs(output_dir, exist_ok=True)
    
    # Get active displays
    (err, display_ids, count) = Quartz.CGGetActiveDisplayList(10, None, None)
    
    results = []
    for i, did in enumerate(display_ids):
        output_path = os.path.join(output_dir, f"display-{i}.jpg")
        info = capture_display(did, output_path, max_width, quality, crop)
        if info:
            results.append(info)
    
    print(json.dumps({"displays": results, "count": len(results)}))


if __name__ == "__main__":
    main()
