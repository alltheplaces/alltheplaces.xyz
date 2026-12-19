import * as maplibregl from 'maplibre-gl';
import MaplibreGeocoder from '@maplibre/maplibre-gl-geocoder';
import * as pmtiles from 'pmtiles';
import style_json from './style.json';

maplibregl.setWorkerUrl("/assets/js/maplibre-gl-worker.min.js");

(async function () {
    const loading = document.getElementById("loading");
    try {
        await init();
    } catch (err) {
        console.error(err);
        loading.textContent = "Sorry, the map failed to load.";
        loading.classList.add("error");
    }

async function init() {
    const protocol = new pmtiles.Protocol({metadata: true});
    maplibregl.addProtocol("pmtiles", protocol.tile);

    const map_style = await fetch("https://api.protomaps.com/styles/v2/dark.json?key=6b3075154236e963").then(r => r.json());
    const {pmtiles_url, run_id} = await fetch("https://data.alltheplaces.xyz/runs/latest.json").then(r => r.json());

    map_style.sources.alltheplaces = {
      type: "vector",
      url: `pmtiles://${pmtiles_url}`,
      attribution: `Places: <a href="/">All The Places</a> ${run_id}`,
    };
    map_style.sources.protomaps.attribution =
      'Basemap: <a href="https://openstreetmap.org/copyright">© OpenStreetMap</a> contributors, <a href="https://protomaps.com">Protomaps</a>';
    map_style.layers.push(...style_json.layers);

    const map = (window.map = new maplibregl.Map({
        container: "map",
        style: map_style,
        center: [0, 0],
        zoom: 1,
        hash: true,
    }));

    map.addControl(new maplibregl.ScaleControl());
    map.addControl(new maplibregl.NavigationControl({showCompass: false}), "top-left");
    map.addControl(
        new maplibregl.GeolocateControl({
            positionOptions: {
                enableHighAccuracy: false,
            },
            trackUserLocation: true,
            showUserHeading: true,
        }),
        "top-left"
    );
    map.dragRotate.disable();
    map.touchZoomRotate.disableRotation();
    map.touchPitch.disable();
    map.keyboard.disableRotation();
    map.getCanvas().focus();

    map.on("click", "output", (e) => {
        const cluster = e.features.find((x) => x.properties.clustered);
        if (cluster) {
            // Zoom around the click point so the clicked dot stays under the cursor
            map.easeTo({
                around: e.lngLat,
                zoom: 1 + map.getZoom(),
            });
        } else {
            openPopup(e.features, e.lngLat);

            const first = e.features[0];
            map.easeTo({
                center: first.geometry.coordinates,
            });
        }
    });

    // Shareable links: the map position lives in the URL hash (maplibre's `hash` option) and
    // the open feature is identified by the `spider` and `ref` query parameters.
    let currentPopup = null;

    function setSharedFeature(feature) {
        const url = new URL(window.location.href);
        const props = feature ? feature.properties : {};
        for (const [param, key] of [["spider", "@spider"], ["ref", "ref"]]) {
            if (props[key]) {
                url.searchParams.set(param, props[key]);
            } else {
                url.searchParams.delete(param);
            }
        }
        window.history.replaceState(window.history.state, "", url);
    }

    function openPopup(features, lngLat) {
        const popupContents = document.createElement("div");
        for (let i = 0; i < features.length; i++) {
            popupContents.append(renderFeature(features[i]));
            if (i + 1 < features.length) {
                popupContents.append(document.createElement("hr"));
            }
        }

        const copy = document.createElement("button");
        copy.type = "button";
        copy.className = "copy-link";
        copy.textContent = "Copy link";
        copy.addEventListener("click", async () => {
            try {
                await navigator.clipboard.writeText(window.location.href);
                copy.textContent = "Copied!";
            } catch (err) {
                copy.textContent = "Copy failed";
            }
            setTimeout(() => (copy.textContent = "Copy link"), 2000);
        });
        popupContents.append(copy);

        if (currentPopup) {
            currentPopup.remove();
        }
        const popup = new maplibregl.Popup({
            className: "places-popup",
            maxWidth: "400px",
        })
            .setLngLat(lngLat)
            .setDOMContent(popupContents)
            .addTo(map);
        currentPopup = popup;
        setSharedFeature(features[0]);

        popup.once("close", () => {
            map.getCanvas().focus();
            if (currentPopup === popup) {
                currentPopup = null;
                setSharedFeature(null);
            }
        });
    }

    // Reopen the popup for a shared link once the map has drawn the feature
    const sharedParams = new URLSearchParams(window.location.search);
    if (sharedParams.has("spider") || sharedParams.has("ref")) {
        map.once("idle", () => {
            const match = map.queryRenderedFeatures({layers: ["output"]}).find(
                (f) =>
                    !f.properties.clustered &&
                    (!sharedParams.has("spider") || f.properties["@spider"] === sharedParams.get("spider")) &&
                    (!sharedParams.has("ref") || f.properties.ref === sharedParams.get("ref"))
            );
            if (match) {
                openPopup([match], match.geometry.coordinates);
            }
        });
    }

    map.on("mouseenter", "output", function () {
        map.getCanvas().style.cursor = "pointer";
    });

    map.on("mouseleave", "output", function () {
        map.getCanvas().style.cursor = "";
    });

    function renderFeature(feature) {
        const [x, y] = feature.geometry.coordinates.map((p) => +p.toFixed(6));
        const props = Object.entries(feature.properties);
        props.sort((a, b) => a[0].localeCompare(b[0]));
        const formatValue = (k, v) => {
            switch (k) {
                case "phone": {
                    const a = document.createElement("a");
                    a.href = `tel:${v}`;
                    a.textContent = v;
                    return a;
                }
                case "email": {
                    const a = document.createElement("a");
                    a.href = `mailto:${v}`;
                    a.textContent = v;
                    return a;
                }
                case "website":
                case "image": {
                    const a = document.createElement("a");
                    a.target = "_blank";
                    a.href = a.textContent = v;
                    return a;
                }
                case "contact:twitter": {
                    const a = document.createElement("a");
                    a.target = "_blank";
                    a.href = v.toLowerCase().startsWith("http") ? v : `https://x.com/${v}`;
                    a.textContent = v;
                    return a;
                }
                case "contact:facebook": {
                    const a = document.createElement("a");
                    a.target = "_blank";
                    a.href = v.toLowerCase().startsWith("http") ? v : `https://www.facebook.com/${v}`;
                    a.textContent = v;
                    return a;
                }
                case "brand:wikidata":
                case "operator:wikidata":
                case "located_in:wikidata": {
                    const a = document.createElement("a");
                    a.target = "_blank";
                    a.href = `https://www.wikidata.org/wiki/${v}`;
                    a.textContent = v;
                    return a;
                }
                case "nsi_id": {
                    const a = document.createElement("a");
                    a.target = "_blank";
                    const u = new URL("https://nsi.guide/");
                    u.searchParams.set("id", v);
                    a.href = u;
                    a.textContent = v;
                    return a;
                }
                case "@spider": {
                    const a = document.createElement("a");
                    a.target = "_blank";
                    const u = new URL(
                        "https://github.com/alltheplaces/alltheplaces/search"
                    );
                    u.searchParams.set("q", `path:locations/spiders /name = "${v}"/`);
                    a.href = u;
                    a.textContent = v;
                    return a;
                }
                default:
                    return v;
            }
        };
        const e = document.createElement("pre");
        const coord = document.createElement("a");
        coord.target = "_blank";
        coord.href = `https://www.openstreetmap.org/?mlat=${y}&mlon=${x}`;
        coord.textContent = `${x},${y}`;
        e.append(coord, "\n");
        for (let i = 0; i < props.length; i++) {
            const [k, v] = props[i];
            e.append(k, "=", formatValue(k, v));
            if (i + 1 < props.length) {
                e.append("\n");
            }
        }
        return e;
    }

    const geocoderApi = {
        forwardGeocode: async (config) => {
            const features = [];
            try {
                const request =
                    `https://nominatim.openstreetmap.org/search?q=${config.query
                    }&format=geojson&polygon_geojson=1&addressdetails=1`;
                const response = await fetch(request);
                const geojson = await response.json();
                for (const feature of geojson.features) {
                    const center = [
                        feature.bbox[0] +
                        (feature.bbox[2] - feature.bbox[0]) / 2,
                        feature.bbox[1] +
                        (feature.bbox[3] - feature.bbox[1]) / 2
                    ];
                    const point = {
                        type: 'Feature',
                        geometry: {
                            type: 'Point',
                            coordinates: center
                        },
                        place_name: feature.properties.display_name,
                        properties: feature.properties,
                        text: feature.properties.display_name,
                        place_type: ['place'],
                        // Lets the geocoder fit the map to Nominatim's bounding box instead of flying to its center
                        bbox: feature.bbox,
                        center
                    };
                    features.push(point);
                }
            } catch (e) {
                console.error(`Failed to forwardGeocode with error: ${e}`);
            }

            return {
                features
            };
        }
    };

    map.addControl(
        new MaplibreGeocoder(geocoderApi, {
            maplibregl,
            // Options for fitting to a result's bounding box (don't zoom in absurdly far on tiny ones)
            flyTo: {padding: 40, maxZoom: 16},
        }),
        "top-right"
    );

    // Hide the loading message once the map has drawn its first complete frame
    map.once("idle", () => {
        loading.hidden = true;
    });
}
})();

import './scale.fix.js';
