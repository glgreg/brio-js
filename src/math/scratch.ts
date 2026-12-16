/**
 * A mutable `{ x, y }` with a hidden class of its own, for scratch values written every frame (world positions of
 * culling, collision sweeps, sprite drawing, the physics step).
 *
 * Plain `{ x: 0, y: 0 }` literals share one V8 map with every other `{ x, y }` literal of the page, engine and game
 * alike. Once any of them holds a value that is not a number, the fields of that map become tagged, and every store
 * of a fractional number into them allocates a number box: per object and per frame in a loop. The fields of this
 * class stay unboxed doubles, so a store does not allocate.
 *
 * @internal
 */
export class ScratchVec2 {
    public x = 0;
    public y = 0;
}

/**
 * The 3D counterpart of `ScratchVec2`: a mutable `{ x, y, z }` with a hidden class of its own.
 *
 * @internal
 */
export class ScratchVec3 {
    public x = 0;
    public y = 0;
    public z = 0;
}
