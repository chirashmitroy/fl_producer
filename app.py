#!/usr/bin/env python3
"""Csnister desktop app.  Usage:  pythonw app.py [project_name]"""
import sys

if __name__ == "__main__":
    project = sys.argv[1] if len(sys.argv) > 1 else "default"
    from producer.desktop import main
    main(project)
