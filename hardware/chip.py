"""R0 chip centerline and mating-window CAD (millimetres, viewed from above)."""

import csv
from pathlib import Path

HERE = Path(__file__).resolve().parent
FAB = HERE / "fabrication"
SIZE = (76.0, 26.0)
FLOW_ROWS = (5.5, 10.5, 15.5, 20.5)
CORES = [(14.0, y) for y in FLOW_ROWS] + [(56.0, 21.5), (52.0, 13.0)]
GAS_PORTS = [(x, y + 2.1) for x, y in CORES[:4]] + [(56, 24.1), (52, 15.5)]
WELL = (61.0, 13.0, 1.30)
WINDOW = (56.5, 9.5, 65.5, 16.5)
CHANNELS = [[(5.0, y), (22.0, y)] for y in FLOW_ROWS] + [
    [(22, 5.5), (22, 20.5)],
    [(22, 13), (28, 13), (28, 17.5), (32, 17.5), (32, 8.5), (36, 8.5),
     (36, 17.5), (40, 17.5), (40, 13), (46.5, 13), (59.7, 13)],
    [(46.5, 13), (46.5, 21.5), (68.5, 21.5)],
    [(62.3, 13), (65.0, 13), (71.5, 13)],
]
LIQUID_PORTS = [(f"L{i}", 5, y, 0.75, name) for i, (y, name) in enumerate(zip(
    FLOW_ROWS, ("低糖载液", "高糖载液", "GLP-1 刺激剂支路", "备用清洗液")), 1)] + [
    ("W1", 68.5, 21.5, 0.75, "旁路废液"),
    ("W2", 71.5, 13, 0.75, "培养腔出口"),
    ("S1", 61, 13, 1.20, "封闭式装样孔，装样后透明盖封闭"),
]


def rectangle(x1, y1, x2, y2):
    return [(x1, y1), (x2, y1), (x2, y2), (x1, y2), (x1, y1)]


def to_dxf(filename, polylines, circles):
    layers = dict.fromkeys([name for name, _ in polylines] + [name for name, *_ in circles])
    pairs = [(0, "SECTION"), (2, "HEADER"), (9, "$ACADVER"), (1, "AC1015"),
             (9, "$INSUNITS"), (70, 4), (0, "ENDSEC"),
             (0, "SECTION"), (2, "TABLES"), (0, "TABLE"), (2, "LAYER"), (70, len(layers))]
    for index, layer in enumerate(layers, 1):
        pairs += [(0, "LAYER"), (2, layer), (70, 0), (62, index), (6, "CONTINUOUS")]
    pairs += [(0, "ENDTAB"), (0, "ENDSEC"), (0, "SECTION"), (2, "ENTITIES")]
    for layer, points in polylines:
        for (a, b), (c, d) in zip(points, points[1:]):
            pairs += [(0, "LINE"), (8, layer), (10, a), (20, b), (30, 0), (11, c), (21, d), (31, 0)]
    for layer, x, y, diameter in circles:
        pairs += [(0, "CIRCLE"), (8, layer), (10, x), (20, y), (30, 0), (40, diameter / 2)]
    pairs += [(0, "ENDSEC"), (0, "EOF")]
    filename.write_text("".join(f"{code}\n{value}\n" for code, value in pairs), encoding="ascii")


def gas_paths():
    return [[(x, y - 0.42), (x, port[1])] for (x, y), port in zip(CORES, GAS_PORTS)]


def interface_checks():
    assert len(GAS_PORTS) == len(CORES) == 6
    assert len({(x, y) for x, y in GAS_PORTS}) == 6
    assert CORES[4][1] == 21.5 and CORES[5][1] == 13
    for (x, y), (gx, gy) in zip(CORES, GAS_PORTS):
        assert x == gx and y < gy < SIZE[1]
        assert not (WINDOW[0] <= gx <= WINDOW[2] and WINDOW[1] <= gy <= WINDOW[3])
    assert WINDOW[0] < WELL[0] < WINDOW[2] and WINDOW[1] < WELL[1] < WINDOW[3]


def export_chip():
    interface_checks()
    chip = FAB / "02_微流控"
    optics = FAB / "03_CMOS光学"
    chip.mkdir(parents=True, exist_ok=True)
    optics.mkdir(parents=True, exist_ok=True)
    outline = [("KEEP_CHIP_OUTLINE", rectangle(0, 0, *SIZE))]
    to_dxf(chip / "ISL6_R0_液路中心线.dxf", outline + [("FLUID_CL_W025", path) for path in CHANNELS],
           [("LIQUID_PORT", x, y, d) for _, x, y, d, _ in LIQUID_PORTS]
           + [("WELL_D260", WELL[0], WELL[1], 2 * WELL[2])])
    to_dxf(chip / "ISL6_R0_气路与阀中心.dxf", outline + [("GAS_CL_W040", points) for points in gas_paths()]
           + [("KEEP_OPTICAL_WINDOW", rectangle(*WINDOW))],
           [("GAS_PORT", x, y, 0.85) for x, y in GAS_PORTS]
           + [("VALVE_CENTER", x, y, 0.50) for x, y in CORES])
    to_dxf(optics / "ISL6_R0_载台光学窗口.dxf", outline + [("OPTICAL_CLEAR_WINDOW", rectangle(*WINDOW)),
            ("CHAMBER_ROI_3X3", rectangle(59.5, 11.5, 62.5, 14.5))],
           [("WELL_CENTER", WELL[0], WELL[1], 0.2)])
    with (chip / "端口与阀地址.csv").open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["编号", "层", "X_mm", "Y_mm", "开孔直径_mm", "用途"])
        writer.writerows((name, "液路", x, y, diameter, meaning)
                         for name, x, y, diameter, meaning in LIQUID_PORTS)
        writer.writerows((f"P{i}", "气路", x, y, 0.85, f"独立驱动 V{i}")
                         for i, (x, y) in enumerate(GAS_PORTS, 1))
        writer.writerows((f"V{i}", "膜阀中心", x, y, "", "常开；气压关闭")
                         for i, (x, y) in enumerate(CORES, 1))


if __name__ == "__main__":
    export_chip()
