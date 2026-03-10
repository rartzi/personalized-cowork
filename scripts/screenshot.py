#!/usr/bin/env python3
"""
Capture screenshots of each display, only showing visible (on-screen) windows.
Uses macOS Core Graphics API via Quartz for accurate capture at full Retina resolution.
Saves each display as a separate PNG file, resized to a target width for readability.

Usage: python3 screenshot.py [output_dir] [max_width]
  output_dir: Directory for output files (default: /tmp/az-avatar-screenshots)
  max_width:  Max width in pixels for each image (default: 2000)

Output files: display-0.png, display-1.png, etc.
Prints JSON with file paths and display info to stdout.
"""

import sys
import os
import json
import Quartz


def capture_display(display_id, output_path, max_width=2000):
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
        
        # Create a bitmap context for resizing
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
    
    # Save as PNG using CGImageDestination
    from CoreFoundation import CFURLCreateWithFileSystemPath, kCFAllocatorDefault, kCFURLPOSIXPathStyle
    url = CFURLCreateWithFileSystemPath(kCFAllocatorDefault, output_path, kCFURLPOSIXPathStyle, False)
    dest = Quartz.CGImageDestinationCreateWithURL(url, "public.png", 1, None)
    if dest:
        Quartz.CGImageDestinationAddImage(dest, image, None)
        Quartz.CGImageDestinationFinalize(dest)
    
    return {"width": width, "height": height, "path": output_path}


def main():
    output_dir = sys.argv[1] if len(sys.argv) > 1 else "/tmp/az-avatar-screenshots"
    max_width = int(sys.argv[2]) if len(sys.argv) > 2 else 2000
    
    os.makedirs(output_dir, exist_ok=True)
    
    # Get active displays
    (err, display_ids, count) = Quartz.CGGetActiveDisplayList(10, None, None)
    
    results = []
    for i, did in enumerate(display_ids):
        output_path = os.path.join(output_dir, f"display-{i}.png")
        info = capture_display(did, output_path, max_width)
        if info:
            results.append(info)
    
    print(json.dumps({"displays": results, "count": len(results)}))


if __name__ == "__main__":
    main()
