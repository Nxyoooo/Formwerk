# Formwerk CAD – parametrisches 3D-CAD im Browser

Ein Konstruktionsprogramm im Stil von Fusion 360, das komplett im Browser läuft.
Die Geometrie berechnet ein echter B-Rep-Kernel (**OpenCascade** über *replicad*, als WebAssembly in einem Web Worker).
Die Darstellung übernimmt **three.js**. Es gibt kein Backend und kein Konto. Modelle werden automatisch im Browser zwischengespeichert und lassen sich als Datei sichern.

## Starten

ES-Module und WebAssembly brauchen einen Webserver:

```bash
git clone https://github.com/Nxyoooo/Formwerk.git
cd Formwerk
python3 -m http.server 8080
```

Dann <http://localhost:8080/> öffnen. Alternativ lässt sich der Ordner unverändert über GitHub Pages, Netlify o. Ä. veröffentlichen. Unter **Datei → Beispielmodell laden** gibt es einen parametrischen Lagerbock zum Ausprobieren.

## Funktionen

**Skizzieren** (2D mit geometrischem Constraint-Solver)
- Linie/Linienzug, Rechteck (2 Punkte / Mitte), Kreis (Mitte / 3 Punkte), Bogen (3 Punkte / Mittelpunkt), Polygon, Langloch, Punkt
- Skizzen-Abrundung, Trimmen, Versatz, Spiegeln, Konstruktionslinien, **Projizieren** von Körperkanten
- Abhängigkeiten: koinzident, horizontal, vertikal, parallel, lotrecht, tangential, gleich, konzentrisch, Mittelpunkt, kollinear, symmetrisch, fixiert
- Bemaßungen: Länge, Abstand (ausgerichtet/horizontal/vertikal), Radius, Durchmesser, Winkel, Punkt–Linie. Werte können Ausdrücke mit Parametern sein (`breite / 2 + 5`)
- Fang auf Punkte, Mittelpunkte, Kurven und Raster; automatische H/V-Abhängigkeiten
- Freiheitsgrad-Anzeige („vollständig bestimmt“), Punkte und Linien lassen sich ziehen
- Skizzen auf Ursprungsebenen, Versatzebenen oder beliebigen ebenen Körperflächen; DXF-Export

**Volumenmodellierung** (parametrisch, mit Zeitleiste)
- Extrusion (Abstand, symmetrisch, zwei Seiten, durch alle, Verjüngung), Drehung, Erhebung (Loft), Sweep
- Bohrung (einfach, zylindrische und kegelige Senkung, Sackloch mit Spitze, durchgehend, mehrere Positionen)
- Grundkörper: Quader, Zylinder, Kugel, Torus, Kegel, Feder/Spirale
- Vorgänge: neuer Körper, verbinden, ausschneiden, Schnittmenge
- Drücken/Ziehen, Abrunden, Fase, Wandstärke (Schale), Kombinieren, Körper teilen, Verschieben/Drehen/Kopieren, Skalieren, Muster (rechteckig/kreisförmig), Spiegeln, Entfernen
- Versatzebenen (auch geneigt)

**Parametrik und Verlauf**
- Zeitleiste: Features bearbeiten (Doppelklick), unterdrücken, umbenennen, löschen; Markierung ziehen, um zurückzurollen
- Benutzerparameter mit Ausdrücken und Einheiten (mm, cm, m, in, deg); Änderungen bauen das ganze Modell neu auf
- Rückgängig/Wiederholen für alle Schritte, Live-Vorschau in jedem Befehlsdialog

**Prüfen**
- Messen (Abstand, Kantenlänge, Flächeninhalt, Winkel)
- Querschnittsanalyse mit eingefärbten Schnittflächen
- Physikalische Eigenschaften: Masse, Volumen, Oberfläche, Schwerpunkt, Abmessungen, mit Materialdatenbank (Stahl, Aluminium, Messing, PLA, Holz …)

**Ansicht**
- ViewCube, Orbit/Schwenken/Zoom zum Cursor, Perspektive/orthografisch
- Darstellung schattiert, schattiert mit Kanten, Drahtmodell, Röntgen; Raster und Ursprungsebenen

**Dateien**
- Projekt speichern/öffnen (`.formwerk.json`), automatische Zwischenspeicherung
- Import STEP und STL, Export **STEP**, STL, OBJ, PNG-Bildschirmfoto, Skizzen als DXF

## Bedienung

| Aktion | Eingabe |
|---|---|
| Orbit | rechte Maustaste ziehen (oder Umschalt + mittlere Taste) |
| Schwenken | mittlere Maustaste ziehen |
| Zoom | Mausrad (zum Cursor) |
| Skizze / Extrusion / Bohrung / Abrunden | S / E / H / F |
| Drücken/Ziehen / Verschieben / Messen | Q / M / I |
| In der Skizze: Linie / Rechteck / Kreis / Bogen / Polygon | L / R / C / A / P |
| Bemaßung / Trimmen / Versatz / Projizieren / Konstruktion | D / T / O / J / X |
| Rückgängig / Wiederholen / Speichern | Strg+Z / Strg+Y / Strg+S |

## Aufbau

| Datei | Aufgabe |
|---|---|
| `js/app.js` | Oberfläche, Dokumentmodell, Zeitleiste, Browser, Befehlsdialoge, Undo/Redo, Dateien |
| `js/kernel-worker.js` | Web Worker mit OpenCascade: baut die Feature-Zeitleiste mit Zwischenspeicher auf, erzeugt Netze, Export |
| `js/sketch-core.js` | Skizzen-Datenmodell, Constraint-Solver (minimale Norm, Gauss-Newton) und Profilerkennung (planare Flächen mit Löchern) |
| `js/sketcher.js` | Interaktiver Skizzen-Editor |
| `js/viewport.js` | three.js-Ansicht, Kamera, ViewCube, Auswahl (Flächen, Kanten, Körper, Profile) |
| `js/commands.js` | Feature-Definitionen (Dialogfelder, Standardwerte), Materialien |
| `js/expr.js` | Ausdrucks-Auswertung für Parameter |

Topologische Referenzen (ausgewählte Flächen und Kanten) werden geometrisch gespeichert (Mittelpunkt, Normale) und nach jeder Änderung der nächstliegenden Fläche oder Kante zugeordnet.

## Grenzen gegenüber Fusion 360

Folgendes fehlt bewusst: Baugruppen mit Gelenken, 2D-Zeichnungsableitung, Freiformflächen (T-Splines), Blech, CAM, Simulation/FEM, generatives Design, Rendering und Cloud-Zusammenarbeit.
Jedes dieser Module ist für sich ein eigenes Großprojekt.

## Lizenzen

- three.js: MIT (`vendor/three/LICENSE`)
- replicad: MIT (`vendor/replicad/LICENSE`)
- OpenCascade (replicad-opencascadejs): LGPL-2.1 (`vendor/replicad/LICENSE-opencascade.txt`)
- Schrift Inter: SIL Open Font License (`vendor/fonts/LICENSE-Inter.txt`)
