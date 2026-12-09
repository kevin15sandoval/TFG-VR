# Godot sin uso (archivado)

Ficheros que ninguna escena ni script referencia (ni por ruta ni por `uid://`), comprobado antes de archivarlos:

- `gem.gd`: versión antigua; la vigente es `scenes/gem.gd`.
- `gem_spawer.gd`: versión antigua con errata; la vigente es `scenes/gem_spawner.gd`.
- `sketchfab_scene*.tscn`: escenas de prueba de modelos.

`.gdignore` evita que Godot los importe. Se conservan por si hay que recuperarlos (`git mv` de vuelta).
