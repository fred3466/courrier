#!/bin/sh
# Régénère les icônes de l'application (public/icons) à partir des SVG de ce dossier. Demande rsvg-convert.
set -e
cd "$(dirname "$0")"
OUT=../../public/icons
render() { sed "s/RADIUS/$2/;s/SCALE/$3/" icon.svg | rsvg-convert -w "$1" -h "$1" -o "$OUT/$4"; }
render 192 112 1 icon-192.png
render 512 112 1 icon-512.png
# Icône « maskable » : fond plein, dessin réduit pour tenir dans la zone sûre.
render 512 0 0.78 icon-maskable-512.png
render 180 0 0.9 apple-touch-icon.png
rsvg-convert -w 96 -h 96 badge.svg -o "$OUT/badge-96.png"
