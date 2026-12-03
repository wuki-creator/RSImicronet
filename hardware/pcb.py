"""Generate and geometrically check the six-channel R0 KiCad carrier layout."""

import csv
import heapq
import json
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid5, NAMESPACE_URL

import numpy as np

HERE = Path(__file__).resolve().parent
OUT = HERE / "fabrication" / "01_PCB"
LENGTH, HEIGHT = 82, 59
GRID = 0.25
CLEARANCE = 0.25
LAYERS = ("F.Cu", "B.Cu")
MOUNTS = ((4, 4), (78, 4), (4, 55), (78, 55))
RAIL, GND = "+12V_SAFE", "GND"
VALVES = [f"V{channel}_LOW" for channel in range(1, 7)]
CMDS = [f"CMD{channel}" for channel in range(1, 7)]


@dataclass(frozen=True)
class Pad:
    ref: str
    pin: int
    x: float
    y: float
    net: str = ""
    w: float = 1.8
    h: float = 1.8
    drill: float = 1.0


def parts():
    groups = {}
    pico_pins = {pin: net for pin, net in zip((7, 6, 5, 4, 2, 1), CMDS)}
    pico_pins.update({3: GND, 8: GND})
    groups["U1"] = ("Raspberry Pi Pico module", [
        Pad("U1", pos, 30.78 if pos <= 20 else 13,
            5.5 + 2.54 * (20 - pos if pos <= 20 else pos - 21), pico_pins.get(pos, ""))
        for pos in range(1, 41)
    ])
    chip = {**dict(zip(range(1, 7), CMDS)), **dict(zip(range(16, 10, -1), VALVES)),
            7: GND, 8: GND, 9: RAIL}
    groups["U2"] = ("TPL7407LDR", [
        Pad("U2", pos, 45.25 if pos <= 8 else 50.75,
            22.5 + 1.27 * (pos - 1 if pos <= 8 else 16 - pos),
            chip.get(pos, ""), 1.65, 0.64, 0)
        for pos in range(1, 17)
    ])
    groups["J1"] = ("12V SAFE / GND", [
        Pad("J1", 1, 65, 6.5, RAIL, 2.8, 2.8, 1.30),
        Pad("J1", 2, 70.08, 6.5, GND, 2.8, 2.8, 1.30),
    ])
    groups["C1"] = ("100uF 25V", [
        Pad("C1", 1, 56.5, 10.5, RAIL),
        Pad("C1", 2, 59.0, 10.5, GND),
    ])
    groups["C2"] = ("100nF 50V", [
        Pad("C2", 1, 54.8, 34.5, RAIL, 0.95, 1.35, 0),
        Pad("C2", 2, 56.6, 34.5, GND, 0.95, 1.35, 0),
    ])
    for index, name in enumerate(VALVES, 1):
        ref = f"J{index + 1}"
        y = 14 + (index - 1) * 7.1
        groups[ref] = (f"COIL{index}", [
            Pad(ref, 1, 74, y, RAIL, 1.5, 1.5, 0.75),
            Pad(ref, 2, 72, y, name, 1.5, 1.5, 0.75),
        ])
    return groups


def coord(pad):
    return round(pad.x / GRID), round(pad.y / GRID)


def route_width(net):
    return 0.62 if net in (RAIL, GND) else (0.40 if net in VALVES else 0.26)


def line_grid(start, end):
    distance = max(abs(start[0] - end[0]), abs(start[1] - end[1]))
    return [(round(x), round(y)) for x, y in zip(
        np.linspace(start[0], end[0], distance + 1), np.linspace(start[1], end[1], distance + 1)
    )]


def mark(board, u, v, radius, rx=None, ry=None):
    rx, ry = radius if rx is None else rx, radius if ry is None else ry
    x0, x1 = max(0, int(np.ceil((u - rx) / GRID))), min(board.shape[1], int((u + rx) / GRID) + 1)
    y0, y1 = max(0, int(np.ceil((v - ry) / GRID))), min(board.shape[0], int((v + ry) / GRID) + 1)
    board[y0:y1, x0:x1] = True


def obstacle_map(pads, copper, net, via=False):
    half = 0.38 if via else route_width(net) / 2
    mask = np.zeros((2, round(HEIGHT / GRID) + 1, round(LENGTH / GRID) + 1), bool)
    inset = round((0.9 + half) / GRID)
    mask[:, :inset, :] = mask[:, -inset:, :] = True
    mask[:, :, :inset] = mask[:, :, -inset:] = True
    margin = half + CLEARANCE + (0.09 if via else 0.06)
    for p in pads:
        if p.net == net:
            continue
        for layer in (0, 1) if p.drill else (0,):
            mark(mask[layer], p.x, p.y, 0, rx=p.w / 2 + margin, ry=p.h / 2 + margin)
    for x, y in MOUNTS:
        for layer in range(2):
            mark(mask[layer], x, y, 2.25 + half)
    for other_net, x, y, layer, thickness in copper:
        if other_net == net:
            continue
        mark(mask[layer], x * GRID, y * GRID, thickness / 2 + margin)
    return mask


def astar(block, via_block, starts, goals):
    _, rows, cols = block.shape
    destinations = set(goals)
    margin = 25
    x0 = max(0, min(p[0] for p in starts + goals) - margin)
    x1 = min(cols - 1, max(p[0] for p in starts + goals) + margin)
    y0 = max(0, min(p[1] for p in starts + goals) - margin)
    y1 = min(rows - 1, max(p[1] for p in starts + goals) + margin)

    def heuristic(x, y, layer):
        return min(abs(x - xx) + abs(y - yy) + 10 * (layer != ll)
                   for xx, yy, ll in goals)

    queue, prior, costs = [], {}, {}
    for point in starts:
        x, y, layer = point
        if not block[layer, y, x]:
            heapq.heappush(queue, (heuristic(x, y, layer), 0, point))
            costs[point] = 0
            prior[point] = None
    while queue:
        _, cost, point = heapq.heappop(queue)
        if cost != costs[point]:
            continue
        if point in destinations:
            result = [point]
            while prior[result[-1]] is not None:
                result.append(prior[result[-1]])
            return result[::-1]
        x, y, layer = point
        adjacent = [(x + 1, y, layer), (x - 1, y, layer),
                    (x, y + 1, layer), (x, y - 1, layer)]
        if not via_block[:, y, x].any():
            adjacent.append((x, y, 1 - layer))
        for nx, ny, nl in adjacent:
            if not (x0 <= nx <= x1 and y0 <= ny <= y1) or block[nl, ny, nx]:
                continue
            next_point = (nx, ny, nl)
            weight = cost + (10 if nl != layer else 1)
            if weight < costs.get(next_point, float("inf")):
                costs[next_point] = weight
                prior[next_point] = point
                heapq.heappush(queue, (weight + 1.09 * heuristic(nx, ny, nl), weight, next_point))
    raise ValueError("No route between pads")


def simplify(points):
    corners = [points[0]]
    direction = None
    for old, new in zip(points, points[1:]):
        step = tuple(b - a for a, b in zip(old, new))
        if direction is not None and step != direction:
            corners.append(old)
        direction = step
    corners.append(points[-1])
    return corners


def route(groups):
    pads = [p for _, group in groups.values() for p in group]
    pairs = defaultdict(list)
    for pad in pads:
        if pad.net:
            pairs[pad.net].append(pad)
    copper, traces, vias = [], [], set()
    for net in [*CMDS, *VALVES, GND, RAIL]:
        mask = obstacle_map(pads, copper, net)
        via_mask = obstacle_map(pads, copper, net, via=True)
        connected = [pairs[net][0]]
        remaining = pairs[net][1:]
        while remaining:
            a, b = min(((a, b) for a in connected for b in remaining),
                       key=lambda p: abs(p[0].x - p[1].x) + abs(p[0].y - p[1].y))
            starts = [(*coord(a), layer) for layer in ((0, 1) if a.drill else (0,))]
            ends = [(*coord(b), layer) for layer in ((0, 1) if b.drill else (0,))]
            try:
                path = astar(mask, via_mask, starts, ends)
            except ValueError as error:
                raise ValueError(f"No route for {net} {a.ref}.{a.pin} to {b.ref}.{b.pin}") from error
            for pad, where in [(a, path[0]), (b, path[-1])]:
                location = where[0] * GRID, where[1] * GRID
                if location != (pad.x, pad.y):
                    traces.append((net, where[2], (pad.x, pad.y), location))
            corners = simplify(path)
            for f, t in zip(corners, corners[1:]):
                sx, sy, z = f
                tx, ty, nz = t
                if nz != z:
                    vias.add((net, sx * GRID, sy * GRID))
                    for layer in (0, 1):
                        copper.append((net, sx, sy, layer, 0.74))
                else:
                    traces.append((net, z, (sx * GRID, sy * GRID), (tx * GRID, ty * GRID)))
                    copper.extend((net, gx, gy, z, route_width(net))
                                  for gx, gy in line_grid((sx, sy), (tx, ty)))
            connected.append(b)
            remaining.remove(b)
    return traces, sorted(vias)


def uid(key):
    return str(uuid5(NAMESPACE_URL, f"islet-flow-r0/{key}"))


def board_file(groups, traces, vias):
    nets = {net: i for i, net in enumerate([GND, RAIL, *CMDS, *VALVES], 1)}
    statements = [
        '(kicad_pcb (version 20240108) (generator "islet_flow_rfq")',
        '(general (thickness 1.6)) (paper "A4")',
        '(layers (0 "F.Cu" signal) (31 "B.Cu" signal) (34 "B.Paste" user) '
        '(35 "F.Paste" user) (36 "B.SilkS" user) (37 "F.SilkS" user) '
        '(38 "B.Mask" user) (39 "F.Mask" user) (44 "Edge.Cuts" user) '
        '(47 "F.CrtYd" user) (49 "F.Fab" user))',
        '(setup (pad_to_mask_clearance 0) (allow_soldermask_bridges_in_footprints no))',
        '(net 0 "")',
    ]
    statements.extend(f'(net {number} "{net}")' for net, number in nets.items())
    statements.append(f'(gr_rect (start 0 0) (end {LENGTH} {HEIGHT}) '
                      f'(stroke (width 0.05) (type default)) (fill none) (layer "Edge.Cuts") (uuid "{uid("outline")}"))')
    for index, (x, y) in enumerate(MOUNTS, 1):
        statements.append(f'(footprint "Custom:NPTH_M3" (layer "F.Cu") (uuid "{uid(f"H{index}")}") '
                          f'(at {x} {y}) (attr through_hole) '
                          '(pad "" np_thru_hole circle (at 0 0) (size 3.2 3.2) '
                          '(drill 3.2) (layers "*.Cu" "*.Mask")))') 
    for ref, (value, pads) in groups.items():
        origin = pads[0].x, pads[0].y
        x, y = origin
        mount = "smd" if all(not p.drill for p in pads) else "through_hole"
        statements.append(f'(footprint "Custom:{ref}_R0" (layer "F.Cu") (uuid "{uid(ref)}") (at {x} {y}) (attr {mount})')
        statements.append(f'(fp_text reference "{ref}" (at 0 -2.8) (layer "F.SilkS") '
                          '(effects (font (size 0.85 0.85) (thickness 0.14))))')
        statements.append(f'(fp_text value "{value}" (at 0 2.8) (layer "F.Fab") hide '
                          '(effects (font (size 0.75 0.75) (thickness 0.12))))')
        for pad in pads:
            style = 'thru_hole circle' if pad.drill else 'smd rect'
            plating = f'(drill {pad.drill}) (layers "*.Cu" "*.Mask")' if pad.drill else '(layers "F.Cu" "F.Paste" "F.Mask")'
            net = f'(net {nets[pad.net]} "{pad.net}")' if pad.net else ""
            statements.append(f'(pad "{pad.pin}" {style} (at {pad.x-x:.4f} {pad.y-y:.4f}) '
                              f'(size {pad.w} {pad.h}) {plating} {net} (uuid "{uid(ref+str(pad.pin))}"))')
        statements.append(")")
    for index, (net, layer, (x1, y1), (x2, y2)) in enumerate(traces):
        statements.append(f'(segment (start {x1:.4f} {y1:.4f}) (end {x2:.4f} {y2:.4f}) '
                          f'(width {route_width(net)}) (layer "{LAYERS[layer]}") (net {nets[net]}) (uuid "{uid(f"s{index}")}"))')
    for index, (net, x, y) in enumerate(vias):
        statements.append(f'(via (at {x} {y}) (size 0.74) (drill 0.35) '
                          f'(layers "F.Cu" "B.Cu") (net {nets[net]}) (uuid "{uid(f"v{index}")}"))')
    statements.append(")")
    (OUT / "VDRV6_R0.kicad_pcb").write_text("\n".join(statements) + "\n", encoding="utf-8")


def write_package(groups, traces, vias):
    OUT.mkdir(exist_ok=True, parents=True)
    board_file(groups, traces, vias)
    with (OUT / "焊盘与网络.csv").open("w", encoding="utf-8-sig", newline="") as file:
        csvout = csv.writer(file)
        csvout.writerow(["参考位号", "焊盘", "X_mm", "Y_mm", "电气网络"])
        csvout.writerows((p.ref, p.pin, f"{p.x:.3f}", f"{p.y:.3f}", p.net or "NC")
                         for _, pads in groups.values() for p in pads)
    report = {"board_mm": [LENGTH, HEIGHT], "nets": 14, "trace_segments": len(traces),
              "vias": len(vias), "nominal_grid_clearance_mm": CLEARANCE,
              "formal_kicad_erc_drc": "pending vendor review"}
    (OUT / "R0_layout_summary.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    design = parts()
    routed = route(design)
    write_package(design, *routed)
    print(f"Routed {len(routed[0])} segments, {len(routed[1])} vias")
