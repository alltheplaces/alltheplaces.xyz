import {fetchHistoryList, getUrlQueryParams, attachDataTableUrlHandlers, updateUrlQueryParam, availableSupplierNames} from './shared.js';
import $ from "jquery";
import DataTable from 'datatables.net-dt';

function getColorGradient(percentage) {
    if (percentage > 98) {
        // Don't mess around with colour gradients for "obviously" good.
        return "rgb(0,255,0)";
    } else if (percentage < 70) {
        // Don't mess around with colour gradients for "obviously" bad.
        return "rgb(255,0,0)";
    }
    // We give the inbetween scenario a colour gradient.
    let inflection = 90
    let red = (percentage > inflection ? 1 - 2 * (percentage - inflection) / 100.0 : 1.0) * 255;
    let green = (percentage > inflection ? 1.0 : 2 * percentage / 100.0) * 255;
    return "rgb(" + red + "," + green + ",0)";
}

const LINK_FORMAT_OPTIONS = [
    ['map', 'Map'],
    ['geojson', 'Feature GeoJSON'],
    ['statistics', 'Spider stats JSON'],
    ['logs', 'Spider error logs'],
];
const GITHUB_URL = "https://github.com/alltheplaces/alltheplaces/tree/master";
const DEFAULT_NUM_RUNS = 5; // Default maximum number of runs to display / compare.
let numRuns = DEFAULT_NUM_RUNS;
let JOSM_AVAILABLE = false;

fetch("http://127.0.0.1:8111/version")
    .then(resp => resp.json())
    .then((resp) => {
        JOSM_AVAILABLE = true;
    })
    .catch((err) => {
        JOSM_AVAILABLE = false;
    });

function calculateStability(row) {
    // Normalise the POI count data such that each run outputs the same maximum number.
    let NORMALISED_MAX_POIS = 10000.0
    let maxFeatures = 0;
    for (let i = 2; i <= numRuns + 1; i++) {
        if (row[i] > maxFeatures) {
            maxFeatures = row[i]
        }
    }
    if (maxFeatures > 0) {
        let multiplier = NORMALISED_MAX_POIS / maxFeatures;
        let sumSqDeviations = 0;
        let runCount = 0;
        // Calculate the variance from the MAXIMUM value for each (normalised count) run that occurred.
        for (let i = 2; i <= numRuns + 1; i++) {
            if (row[i] != null) {
                let dev = NORMALISED_MAX_POIS - (multiplier * row[i]);
                sumSqDeviations += (dev * dev);
                runCount++;
            }
        }
        const stDev = Math.sqrt(sumSqDeviations / runCount);
        // Set a stability number from 0 to 100.
        row[1] = 100 - ((Math.min(stDev, NORMALISED_MAX_POIS) / NORMALISED_MAX_POIS) * 100);
    }
}

// Fetch the stats JSON for a particular run.
async function fetchStatsForHistoryListEntry(entry) {
    const statsResponse = await window.fetch(entry["stats_url"])
    const stats = await statsResponse.json()
    stats["name"] = entry["name"]
    return stats
}

(async function () {
    const URL_QUERY_PARAMS = getUrlQueryParams();

    // Set number of ATP runs to compare from URL parameter or use default
    numRuns = parseInt(URL_QUERY_PARAMS['num_runs']) || DEFAULT_NUM_RUNS;
    if (numRuns < 1) numRuns = 1;
    if (numRuns > 10) numRuns = 10;

    let selectedSupplierName = URL_QUERY_PARAMS['supplier_name'] || null;
    const historyList = await fetchHistoryList(selectedSupplierName);
    historyList.splice(numRuns)
    // Fetch the stats JSON for the runs we will be rendering.
    const statsList = await Promise.all(historyList.map(fetchStatsForHistoryListEntry))

    // Re-pivot the build data by spider.
    const spiderToFilename = {};
    const buildsBySpider = {};
    statsList.forEach(statsRun => {
        let runName = statsRun["name"]
        statsRun.results.forEach(spiderEntry => {
            let spiderName = spiderEntry["spider"];
            spiderToFilename[spiderName] = spiderEntry["filename"];
            buildsBySpider[spiderName] ||= {}
            buildsBySpider[spiderName][runName] = {
                errors: spiderEntry["errors"],
                features: spiderEntry["features"],
                elapsed: spiderEntry["elapsed_time"],
            }
        })
    })

    // Number of errors each spider logged in the most recent run, used for the "Failing" filter.
    const latestRunName = statsList[0]?.["name"];
    const latestErrors = {};
    Object.entries(buildsBySpider).forEach(([spiderName, runs]) => {
        latestErrors[spiderName] = runs[latestRunName]?.errors ?? 0;
    });

    // Compute standard deviation and convert to flat tabular format.
    let data = [];
    Object.entries(buildsBySpider).forEach(entry => {
        // Set spider name as the first entry in the row, second entry is for the run stability calculation.
        const row = [entry[0], null];
        // Now push the number of features in each run for this spider on to the row.
        statsList.forEach(statsRun => {
            let runName = statsRun["name"]
            row.push(entry[1][runName]?.features ?? null)
        })
        // Calculate how "stable" we think the runs have been for this spider based on historical POI counts.
        calculateStability(row)
        // Placeholder for the lazily loaded last error line of the latest run.
        row.push(null)
        // Finally add the row to the data table
        data.push(row);
    });

    // Default link format is Feature GeoJSON, the selector in the table header can change this.
    let linkFormat = Number.isFinite(parseFloat(URL_QUERY_PARAMS['link_format']))
        ? LINK_FORMAT_OPTIONS[parseFloat(URL_QUERY_PARAMS['link_format']) - 1]?.[0]
        : URL_QUERY_PARAMS['link_format']?.trim();
    linkFormat ||= "geojson";

    function onLinkFormatChange() {
        linkFormat = document.getElementById('format-select').value
        updateUrlQueryParam('link_format', linkFormat === 'geojson' ? null : linkFormat);
        dataTable.draw("page")
    }

    function onNumRunsChange() {
        const selectedValue = parseInt(document.getElementById('num-runs-select').value);
        const url = new URL(window.location);
        if (selectedValue === DEFAULT_NUM_RUNS) {
            url.searchParams.delete('num_runs');
        } else {
            url.searchParams.set('num_runs', selectedValue);
        }
        window.location.href = url.toString();
    }

    function onSupplierNameChange() {
        const selectedValue = document.getElementById('supplier-select').value;
        const url = new URL(window.location);
        if (selectedValue === 'null') {
            url.searchParams.delete('supplier_name');
        } else {
            url.searchParams.set('supplier_name', selectedValue);
        }
        window.location.href = url.toString();
    }

    // Filters. "Flatlined" means no features in any of the most recent FLATLINED_RUNS runs
    // (or all of them, if fewer are shown). "Failing" means errors were logged in the latest run.
    const FLATLINED_RUNS = 4;
    let flatlinedOnly = URL_QUERY_PARAMS['flatlined'] === '1';
    let failingOnly = URL_QUERY_PARAMS['failing'] === '1';
    const flatlinedRuns = Math.min(FLATLINED_RUNS, numRuns);

    DataTable.ext.search.push((settings, searchData, dataIndex, rowData) => {
        if (settings.nTable && settings.nTable.id !== 'spider-table') return true;
        if (flatlinedOnly) {
            for (let i = 2; i < 2 + flatlinedRuns; i++) {
                if (rowData[i]) return false;
            }
        }
        if (failingOnly && !(latestErrors[rowData[0]] > 0)) return false;
        return true;
    });

    // The last line of a spider's log is usually the exception that made it fail. Logs are fetched
    // lazily: only for rows being displayed, or for every failing spider when that filter is on.
    const lastErrors = {};
    const LAST_ERROR_COLUMN = numRuns + 2;
    const logBase = historyList[0]?.["output_url"];

    async function fetchLastError(spiderName) {
        try {
            // Note: a Range header would force a CORS preflight, which the data host rejects.
            const resp = await fetch(new URL("logs/" + spiderName + ".txt", logBase));
            if (!resp.ok) return "(log unavailable)";
            const lines = (await resp.text()).split("\n").map(l => l.trim()).filter(l => l);
            return lines[lines.length - 1] || "(empty log)";
        } catch (err) {
            return "(log unavailable)";
        }
    }

    // Fetch queue with limited concurrency so loading ~800 logs doesn't flood the browser.
    const errorQueue = [];
    let errorsInFlight = 0;
    let errorsLoaded = 0;
    let errorsTotal = 0;
    const MAX_CONCURRENT_LOG_FETCHES = 8;

    function updateErrorProgress() {
        const el = document.getElementById('error-progress');
        if (el) {
            el.textContent = errorsLoaded < errorsTotal ? `Loading error messages ${errorsLoaded}/${errorsTotal}…` : "";
        }
    }

    function pumpErrorQueue() {
        while (errorsInFlight < MAX_CONCURRENT_LOG_FETCHES && errorQueue.length) {
            const idx = errorQueue.shift();
            const name = data[idx][0];
            errorsInFlight++;
            fetchLastError(name).then(line => {
                lastErrors[name] = line;
                data[idx][LAST_ERROR_COLUMN] = line;
                dataTable.row(idx).invalidate("data");
                errorsInFlight--;
                errorsLoaded++;
                updateErrorProgress();
                if (errorQueue.length === 0 && errorsInFlight === 0) {
                    dataTable.draw(false);
                } else {
                    pumpErrorQueue();
                }
            });
        }
    }

    function queueLastErrors(indexes) {
        indexes.forEach(idx => {
            const name = data[idx][0];
            if (latestErrors[name] > 0 && !(name in lastErrors)) {
                lastErrors[name] = null; // mark as queued
                errorQueue.push(idx);
                errorsTotal++;
            }
        });
        updateErrorProgress();
        pumpErrorQueue();
    }

    function loadLastErrors() {
        if (!logBase) return;
        if (failingOnly) {
            // Load every failing spider so that searching error text works across the whole table.
            queueLastErrors(data.map((_, idx) => idx));
        } else {
            queueLastErrors(dataTable.rows({page: "current", search: "applied"}).indexes().toArray());
        }
    }

    // Render with datatable
    // First, create the footer HTML dynamically based on number of runs selected.
    const footerHtml = '<tr>' +
        '<th></th><th></th>' +  // Spider name and Stability columns
        Array.from({length: numRuns}, () => '<th></th>').join('') +
        '<th></th>' +  // Last error column
        '</tr>';
    $('#spider-table tfoot').html(footerHtml);

    let dataTable = new DataTable("#spider-table", {
        data,
        lengthMenu: [
            [10, 15, 20, 25, 50, 75, 100, -1],
            [10, 15, 20, 25, 50, 75, 100, "All"],
        ],
        pageLength: parseInt(URL_QUERY_PARAMS['page_length']) || 25,
        layout: {
            topStart: [
                'pageLength',
                { div: { className: 'selector-div' } },
            ],
            topEnd: 'search',
            bottomStart: 'info',
            bottomEnd: 'paging'
        },
        order: [[2, 'desc']],
        search: {search: URL_QUERY_PARAMS['search'] || ''},
        columns: [
            {
                title: "Spider",
                createdCell(cell) {
                    $(cell).html(`${cell.innerText}<a target="_blank" href="${GITHUB_URL}/${spiderToFilename[cell.innerText]}">✎</a>`);
                }
            },
            {
                title: "Stability",
                createdCell(cell, cellData) {
                    const box = $("<div>").addClass("stability-box");
                    if (Number.isFinite(cellData)) {
                        box.css("background-color", getColorGradient(cellData));
                    }
                    $(cell).empty().append(box);
                },
            },
            ...historyList.map(historyEntry => ({
                title: historyEntry["name"],
                createdCell(cell, cellData, rowData) {
                    if (cellData || cellData === 0) {
                        cell.setAttribute("data-value", cellData);
                    }
                },
            })),
            {
                title: "Last error (latest run)",
                orderable: false,
                className: "last-error",
                render(cellData, type, row) {
                    if (type !== "display") return cellData || "";
                    if (!(latestErrors[row[0]] > 0)) return "";
                    return cellData
                        ? $("<span>").attr("title", cellData).text(cellData.length > 140 ? cellData.slice(0, 140) + "…" : cellData).prop("outerHTML")
                        : "…";
                },
            },
        ],
        columnDefs: [
            {
                className: 'dt-center', targets: [1]
            },
            {
                className: 'dt-right', targets: Array.from({length: numRuns}, (_, i) => i + 2)
            },
            {
                targets: statsList.map((_, i) => i + 2),
                createdCell(cell, cellData) {
                    cell.dataset.value = cellData;
                },
            }
        ],
        "footerCallback": function (row, data, start, end, display) {
            let api = this.api()
            // Total up the numeric columns (all next to each)
            let columns = Array.from({length: numRuns}, (_, i) => i + 2);
            for (let i in columns) {
                let total = api
                    .column(columns[i], {filter: "applied"})
                    .data()
                    .reduce(function (a, b) {
                        return a + b;
                    }, 0);
                // Update total in footer
                $(api.column(columns[i]).footer()).html(total.toLocaleString("us-US"));
            }
        },
        "rowCallback": function (row, data, displayNum, displayIndex, dataIndex) {
            for (let i = 2; i <= numRuns + 1; i++) {
                if (data[i] || data[i] === 0) {
                    let linkUrl = null
                    if ((linkFormat === "map") && historyList[i - 2]["output_url"]) {
                        let mapUrl = new URL("https://alltheplaces-data.openaddresses.io/map.html");
                        mapUrl.searchParams.set("show", new URL("output/" + data[0] + ".geojson", historyList[i - 2]["output_url"]).toString());
                        linkUrl = mapUrl.toString();
                    } else if ((linkFormat === "geojson") && historyList[i - 2]["output_url"]) {
                        linkUrl = new URL("output/" + data[0] + ".geojson", historyList[i - 2]["output_url"]).toString()
                    } else if ((linkFormat === "statistics") && historyList[i - 2]["stats_url"]) {
                        linkUrl = new URL(data[0] + ".json", historyList[i - 2]["stats_url"]).toString()
                    } else if ((linkFormat === "logs") && historyList[i - 2]["output_url"]) {
                        linkUrl = new URL("logs/" + data[0] + ".txt", historyList[i - 2]["output_url"]).toString()
                    }

                    let linkData = data[i].toLocaleString("us-US")

                    if (linkUrl) {
                        let linkHtml = '<a href ="' + linkUrl + '">' + linkData + '</a>';
                        if ((linkFormat === "geojson") && JOSM_AVAILABLE) {
                            linkHtml += ' <a href="http://127.0.0.1:8111/import?new_layer=true&download_policy=never&upload_policy=never&url=' + linkUrl + '" target="_blank">J</a>';
                        }
                        $('td:eq(' + i + ')', row).html(linkHtml);
                    } else {
                        $('td:eq(' + i + ')', row).html(linkData);
                    }
                }
            }
        },
    });

    dataTable.on("draw", loadLastErrors);

    const linkFormatOptionsHtml = LINK_FORMAT_OPTIONS.map(([val, label], i) => `<option value="${val}">${label}</option>`).join('');
    let selectorHtml = `<label class="selector-label">Links give <select id="format-select" aria-controls="spider-table">${linkFormatOptionsHtml}</select></label>`;

    // Add selector to control number of previous runs displayed
    const numRunsHtml = Array.from({length: 10}, (_, i) => i + 1)
        .map(num => `<option value="${num}">${num}</option>`).join('');
    selectorHtml += `<label class="selector-label">Previous <select id="num-runs-select" aria-controls="spider-table">${numRunsHtml}</select> runs</label>`;

    // Add supplier name selector if there are multiple supplier sources available
    if (availableSupplierNames.length > 1) {
        const supplierOptionsHtml = '<option value="null">All</option>' +
            availableSupplierNames.map(name => `<option value="${name}">${name}</option>`).join('');
        selectorHtml += `<label class="selector-label">Supplier <select id="supplier-select" aria-controls="spider-table">${supplierOptionsHtml}</select></label>`;
    }

    selectorHtml += `<label class="selector-label"><input type="checkbox" id="flatlined-check" aria-controls="spider-table"> Flatlined (no features in latest ${flatlinedRuns} runs)</label>`;
    selectorHtml += `<label class="selector-label"><input type="checkbox" id="failing-check" aria-controls="spider-table"> Errors in latest run</label>`;
    selectorHtml += `<span class="selector-label" id="error-progress" role="status"></span>`;

    $('div.selector-div').html(selectorHtml);

    // Add the initial values to the various controls and attach update handlers
    document.getElementById('format-select').value = linkFormat;
    document.getElementById('format-select').onchange = onLinkFormatChange;
    document.getElementById('num-runs-select').value = numRuns;
    document.getElementById('num-runs-select').onchange = onNumRunsChange;
    if (availableSupplierNames.length > 1) {
        const supplierSelect = document.getElementById('supplier-select');
        supplierSelect.value = selectedSupplierName || 'null';
        supplierSelect.onchange = onSupplierNameChange;
    }

    const flatlinedCheck = document.getElementById('flatlined-check');
    flatlinedCheck.checked = flatlinedOnly;
    flatlinedCheck.onchange = () => {
        flatlinedOnly = flatlinedCheck.checked;
        updateUrlQueryParam('flatlined', flatlinedOnly ? '1' : null);
        dataTable.draw();
    };
    const failingCheck = document.getElementById('failing-check');
    failingCheck.checked = failingOnly;
    failingCheck.onchange = () => {
        failingOnly = failingCheck.checked;
        updateUrlQueryParam('failing', failingOnly ? '1' : null);
        dataTable.draw();
    };
    // Apply any filters that came from the URL
    if (flatlinedOnly || failingOnly) {
        dataTable.draw();
    }

    // Attach URL update handlers
    attachDataTableUrlHandlers(dataTable, 25);
})();
