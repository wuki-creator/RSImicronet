"""Check copper spacing and connections for the generated R0 placement."""

from collections import defaultdict, deque
from itertools import combinations
from math import hypot

from pcb import CLEARANCE, LENGTH, HEIGHT, MOUNTS, OUT, parts, route, route_width


def cross(a, b, p):
    return (b[0]-a[0]) * (p[1]-a[1]) - (b[1]-a[1]) * (p[0]-a[0])


def point_segment(p, a, b):
    x, y = b[0]-a[0], b[1]-a[1]
    square = x*x + y*y
    portion = max(0, min(1, ((p[0]-a[0])*x + (p[1]-a[1])*y)/square)) if square else 0
    return hypot(p[0]-a[0]-portion*x, p[1]-a[1]-portion*y)


def segment_gap(a, b, c, d):
    if (max(min(a[0], b[0]), min(c[0], d[0])) <= min(max(a[0], b[0]), max(c[0], d[0]))
            and max(min(a[1], b[1]), min(c[1], d[1])) <= min(max(a[1], b[1]), max(c[1], d[1]))
            and cross(a, b, c) * cross(a, b, d) <= 0 and cross(c, d, a) * cross(c, d, b) <= 0):
        return 0.0
    return min(point_segment(a,c,d), point_segment(b,c,d), point_segment(c,a,b), point_segment(d,a,b))


def rectangle_gap(a, b, pad):
    xl, xr = pad.x - pad.w/2, pad.x + pad.w/2
    yl, yr = pad.y - pad.h/2, pad.y + pad.h/2
    if any(xl <= p[0] <= xr and yl <= p[1] <= yr for p in (a, b)):
        return 0.0
    corners = [(xl, yl), (xr, yl), (xr, yr), (xl, yr), (xl, yl)]
    return min(segment_gap(a, b, p, q) for p, q in zip(corners, corners[1:]))


def verify(groups, traces, vias):
    pads = [p for _, seq in groups.values() for p in seq]
    features = [(net, layer, a, b, route_width(net)/2) for net, layer, a, b in traces]
    features.extend((net, layer, (x,y), (x,y), .37) for net, x, y in vias for layer in (0,1))
    minimum = float("inf")
    for net, layer, a, b, rad in features:
        assert min(a[0], b[0], a[1], b[1], LENGTH-a[0], LENGTH-b[0], HEIGHT-a[1], HEIGHT-b[1])-rad >= .70
        assert all(point_segment(m,a,b)-1.6-rad >= .45 for m in MOUNTS)
        for pad in pads:
            if pad.net == net or (layer == 1 and not pad.drill):
                continue
            gap = (point_segment((pad.x,pad.y),a,b)-pad.w/2
                   if pad.drill else rectangle_gap(a,b,pad)) - rad
            if gap < CLEARANCE - 1e-5:
                raise ValueError(f"{net} to pad {pad.ref}.{pad.pin} spacing {gap:.3f} mm")
            minimum = min(minimum, gap)
    for (net, layer, a, b, rad), (other, side, c, d, radius) in combinations(features, 2):
        if net == other or layer != side:
            continue
        gap = segment_gap(a,b,c,d)-rad-radius
        if gap < CLEARANCE - 1e-5:
            raise ValueError(f"{net} to {other} spacing {gap:.3f} mm")
        minimum = min(minimum, gap)

    connected = defaultdict(lambda: defaultdict(set))

    def attach(net, a, b):
        connected[net][a].add(b)
        connected[net][b].add(a)

    for net, layer, a, b in traces:
        attach(net, (*a,layer), (*b,layer))
    for net, x, y in vias:
        attach(net, (x,y,0), (x,y,1))
    for p in pads:
        if p.drill and p.net:
            attach(p.net, (p.x,p.y,0), (p.x,p.y,1))
    for net, graph in connected.items():
        required = {(p.x,p.y,0) for p in pads if p.net == net}
        visited = {next(iter(required))}
        queue = deque(visited)
        while queue:
            node = queue.popleft()
            unseen = graph[node] - visited
            queue.extend(unseen)
            visited.update(unseen)
        assert required <= visited, f"Unconnected {net}"
    return minimum, len(connected)


if __name__ == "__main__":
    package = parts()
    minimum, nets = verify(package, *route(package))
    report = (f"{nets} copper nets continuous in geometric routing model.\n"
              f"Minimum checked trace/via spacing to foreign copper: {minimum:.3f} mm.\n"
              "Scope: physical copper centerline geometry, through-holes, vias and edge clearances.\n"
              "Pending: native KiCad DRC/ERC, footprints, assembly fit and electrical bench check.\n")
    (OUT / "R0_geometry_check.txt").write_text(report, encoding="utf-8")
    print(report)
