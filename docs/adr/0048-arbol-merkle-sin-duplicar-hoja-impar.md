# ADR-0048 · El árbol de Merkle no duplica la hoja impar

- **Estado:** Aceptado
- **Fecha:** 2026-12-29

## Contexto
La revisión del 29-dic (hallazgo M7) mostró que `merkleRoot` emparejaba la última hoja impar consigo misma, así que `[a,b,c]` y `[a,b,c,c]` daban la misma raíz: un registro con una hoja repetida se podía hacer pasar por el original.

## Decisión
- La hoja impar de cada nivel pasa al siguiente sin cambios (no se duplica); la prueba no lleva paso en ese nivel.
- No hay migración ni versión de datos: hoy ninguna raíz se guarda (solo la usa el código y sus tests). Si algún día se guardan o publican raíces, llevarán un número de versión desde el primer día.

## Consecuencias
- Gana: raíces distintas para listas distintas; pruebas válidas de 1 a N hojas (test de 1 a 9).
- Pierde: nada guardado cambia. Las raíces calculadas con la versión anterior ya no coinciden (no existen en producción).
