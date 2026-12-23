"""Regression tests for optimized spatial utilities, aggregation, fishnet, and CRS caching."""

from __future__ import annotations

import math
import os
import sys

from shapely.geometry import GeometryCollection, LineString, MultiPolygon, Point, Polygon, box, mapping

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from api.spatial.operations.aggregation import do_spatial_aggregation  # noqa: E402
from api.spatial.operations.fishnet import do_fishnet  # noqa: E402
from api.spatial.utils import _reproject_features, reproject_geoms_to_3857, reproject_result_to_4326  # noqa: E402
from core.crs_service import resolve_crs_definition  # noqa: E402


def test_reproject_geoms_and_result_parity_with_fallbacks():
    pts_4326 = [Point(118.78, 32.06), Polygon([(118.7, 32.0), (118.8, 32.0), (118.8, 32.1), (118.7, 32.1), (118.7, 32.0)])]
    geoms_3857 = reproject_geoms_to_3857(pts_4326)
    assert len(geoms_3857) == 2
    assert geoms_3857[0].x > 1.3e7
    assert geoms_3857[0].y > 3.7e6

    # Mix 2D fast-path types + 3D Z + GeometryCollection + invalid feature
    result = {
        "features": [
            {"type": "Feature", "properties": {"id": 1}, "geometry": mapping(geoms_3857[0])},
            {"type": "Feature", "properties": {"id": 2}, "geometry": mapping(LineString([(13200000, 3760000), (13201000, 3761000)]))},
            {"type": "Feature", "properties": {"id": 3}, "geometry": mapping(geoms_3857[1])},
            {
                "type": "Feature",
                "properties": {"id": 4},
                "geometry": mapping(MultiPolygon([box(13200000, 3760000, 13200500, 3760500)])),
            },
            {
                "type": "Feature",
                "properties": {"id": 5},
                "geometry": {"type": "Point", "coordinates": [13200000.0, 3760000.0, 12.5]},
            },
            {
                "type": "Feature",
                "properties": {"id": 6},
                "geometry": mapping(GeometryCollection([Point(13200000.0, 3760000.0)])),
            },
            {
                "type": "Feature",
                "properties": {"id": 7},
                "geometry": {"type": "Polygon", "coordinates": "invalid"},
            },
            {"type": "Feature", "properties": {"id": 8}, "geometry": None},
        ],
        "center_points": {
            "type": "FeatureCollection",
            "features": [{"type": "Feature", "properties": {}, "geometry": mapping(geoms_3857[0])}],
        },
    }

    reprojected = reproject_result_to_4326(result)
    assert abs(reprojected["features"][0]["geometry"]["coordinates"][0] - 118.78) < 1e-6
    assert abs(reprojected["features"][0]["geometry"]["coordinates"][1] - 32.06) < 1e-6
    assert isinstance(reprojected["features"][2]["geometry"]["coordinates"], tuple)
    assert len(reprojected["features"][4]["geometry"]["coordinates"]) == 3
    assert reprojected["features"][4]["geometry"]["coordinates"][2] == 12.5
    assert reprojected["features"][5]["geometry"]["type"] == "GeometryCollection"
    # Invalid feature is preserved as-is via fallback warning path
    assert reprojected["features"][6]["geometry"]["coordinates"] == "invalid"
    assert reprojected["features"][7]["geometry"] is None
    assert abs(reprojected["center_points"]["features"][0]["geometry"]["coordinates"][0] - 118.78) < 1e-6


def test_aggregation_grid_strict_interior_and_order():
    bbox = [0.0, 0.0, 100.0, 100.0]
    points = [
        # On boundary / corners — must NOT be counted under box.contains semantics
        Point(0.0, 0.0),
        Point(50.0, 25.0),
        Point(25.0, 50.0),
        Point(100.0, 100.0),
        # Strictly inside cells (col=1,row=0), (col=0,row=1), (col=0,row=0)
        Point(75.0, 25.0),
        Point(25.0, 75.0),
        Point(20.0, 20.0),
        Point(30.0, 30.0),
    ]
    res = do_spatial_aggregation(points, bbox, grid_type="grid", grid_size=50.0)
    assert res["feature_count"] == 3
    assert [f["properties"]["count"] for f in res["features"]] == [2, 1, 1]
    # Matches shapely.geometry.mapping(box(...)) exact ring order & tuple type
    assert res["features"][0]["geometry"] == mapping(box(0.0, 0.0, 50.0, 50.0))
    assert res["features"][1]["geometry"] == mapping(box(0.0, 50.0, 50.0, 100.0))
    assert res["features"][2]["geometry"] == mapping(box(50.0, 0.0, 100.0, 50.0))


def test_aggregation_hexbin_interior_and_clipped_counts():
    bbox = [0.0, 0.0, 4000.0, 4000.0]
    points = [
        Point(2000.0, 2000.0),
        Point(2005.0, 2005.0),
        Point(100.0, 100.0),
        Point(3900.0, 3900.0),
    ]
    res = do_spatial_aggregation(points, bbox, grid_type="hexbin", grid_size=500.0)
    assert res["feature_count"] >= 2
    # Every reported cell count must exactly match Shapely Polygon.contains(point)
    for feat in res["features"]:
        poly = Polygon(feat["geometry"]["coordinates"][0])
        actual = sum(1 for p in points if poly.contains(p))
        assert feat["properties"]["count"] == actual
    # All 4 test points must be covered by at least one hexagon
    covered = [any(Polygon(f["geometry"]["coordinates"][0]).contains(p) for f in res["features"]) for p in points]
    assert all(covered)


def test_fishnet_polygon_line_and_center_points_parity():
    bbox = [0.0, 0.0, 100.0, 100.0]
    poly_res = do_fishnet(bbox, grid_size_meters=50.0, geometry_type="polygon", create_center_points=True)
    assert poly_res["feature_count"] == 4
    assert poly_res["features"][0]["geometry"] == mapping(box(0.0, 0.0, 50.0, 50.0))
    assert poly_res["center_points"]["feature_count"] == 4
    assert poly_res["center_points"]["features"][0]["geometry"] == mapping(Point(25.0, 25.0))

    line_res = do_fishnet(bbox, grid_size_meters=50.0, geometry_type="line", create_center_points=False)
    assert line_res["feature_count"] == 4
    assert line_res["features"][0]["geometry"] == mapping(
        LineString([(0.0, 0.0), (50.0, 0.0), (50.0, 50.0), (0.0, 50.0), (0.0, 0.0)])
    )


def test_resolve_crs_definition_cache_returns_independent_copies():
    first = resolve_crs_definition("EPSG:4490")
    assert first["code"] == "EPSG:4490"
    assert first["areaOfUse"] is not None
    original_name = first["name"]
    original_area_name = first["areaOfUse"]["name"]

    # Mutating returned dicts must not poison subsequent cached calls
    first["name"] = "MUTATED"
    first["areaOfUse"]["name"] = "MUTATED_AREA"

    second = resolve_crs_definition(" EPSG:4490 ")
    assert second["name"] == original_name
    assert second["areaOfUse"]["name"] == original_area_name


def test_reproject_features_non_numeric_coords_fallback_isolated():
    bad_feat = {
        "type": "Feature",
        "properties": {"id": "bad"},
        "geometry": {"type": "Point", "coordinates": ["not-a-number", 0.0]},
    }
    none_feat = {
        "type": "Feature",
        "properties": {"id": "none"},
        "geometry": {"type": "Point", "coordinates": [None, 0.0]},
    }
    good_feat = {
        "type": "Feature",
        "properties": {"id": "good"},
        "geometry": {"type": "Point", "coordinates": [12958412.0, 4852034.0]},
    }
    out = _reproject_features([bad_feat, none_feat, good_feat])
    assert len(out) == 3
    assert out[0] == bad_feat
    assert out[1] == none_feat
    gx, gy = out[2]["geometry"]["coordinates"]
    assert math.isclose(gx, 116.4074, abs_tol=1e-3)
    assert math.isclose(gy, 39.9042, abs_tol=1e-3)
