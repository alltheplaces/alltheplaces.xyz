/**
 * List of all available supplier names from the configuration.
 * This is populated when fetchHistoryList() is first called.
 * @type {string[]}
 */
export let availableSupplierNames = [];

/**
 * Return a list of history entries, sorted by most recent first.
 * @param {string|null} select_name - If set, only select config URLs from entries with a matching name
 */
export async function fetchHistoryList(select_name = null) {
    // The default configuration is the direct ATP history.json
    let my_histories = [
        {
            "name": "ATP",
            "url": "https://data.alltheplaces.xyz/runs/history.json",
        },
    ]
    try {
        // Try and load a config.json file from the serving context. If present then this
        // will override the default configuration above.
        const response = await window.fetch('./config.json')
        if (response.status === 200) {
            let json_response = await response.json()
            my_histories = json_response["histories"]
        }
    } catch (error) {
        // We catch the exception and proceed here as it enables the HTML to be used by the browser
        // on the local file system without crashing out. Handy for development sometimes.
        console.error(error)
    }
    // Store all available supplier names before filtering
    availableSupplierNames = my_histories.map(history => history.name);

    // Filter by name if select_name is provided
    if (select_name !== null && select_name !== undefined && select_name !== '') {
        my_histories = my_histories.filter(history => history.name === select_name)
    }
    let history_runs = []
    for (let i = 0; i < my_histories.length; i++) {
        // Now for each history list go and retrieve the full list and filter down to those with
        // an "insights" URL.
        let history_response = await window.fetch(my_histories[i].url)
        if (history_response.status === 200) {
            let history_json_response = await history_response.json()
            for (let j = 0; j < history_json_response.length; j++) {
                let run_data = history_json_response[j]
                // It's better that URLs in the JSON are relative as that helps when we
                // may need to move things around etc, so cope with it.
                for (const field of ["insights_url", "output_url", "pmtiles_url", "stats_url", "logs_url"]) {
                    if (field in run_data) {
                        // Make URL absolute with respect to serving history.json
                        if (!run_data[field].startsWith("http")) {
                            run_data[field] = new URL(run_data[field], history_response.url).toString()
                        }
                    }
                }
                // It's good to create expected fields in the JSON, some old runs did not have these!
                for (const field of ["size_bytes", "spiders", "stats_url", "total_lines", "pmtiles_url"]) {
                    if (! (field in run_data)) {
                        run_data[field] = null
                    }
                }
                run_data["name"] = run_data["start_time"].replace(/T.*$/,"") + " (" + my_histories[i].name + ")"
                history_runs.push(run_data)
            }
        }
    }
    // Sort into most recent first order.
    history_runs.sort((a, b) => (a["run_id"] < b["run_id"]) ? 1 : ((b["run_id"] < a["run_id"]) ? -1 : 0))
    return history_runs
}

/**
 * Gets URL query parameters and loads values into corresponding form fields.
 */
export function getUrlQueryParams() {
    try {
        const urlParams = new URLSearchParams(window.location.search);
        return Object.fromEntries(urlParams.entries());
    } catch (error) {
        console.error(error);
        return {};
    }
}

/**
 * Updates a URL query parameter in the browser's address bar without reloading the page.
 * @param {string} param - The parameter name to update
 * @param {string|number|null} value - The value to set (or null to remove the parameter)
 */
export function updateUrlQueryParam(param, value) {
    try {
        const url = new URL(window.location);
        if (value === null || value === undefined || value === '') {
            url.searchParams.delete(param);
        } else {
            url.searchParams.set(param, value);
        }
        window.history.replaceState({}, '', url);
    } catch (error) {
        console.error(error);
    }
}

/**
 * Attaches event handlers to a DataTable to update URL query parameters when search or page length changes.
 * @param {Object} dataTable - The DataTable instance
 * @param {number} defaultPageLength - The default page length (to avoid adding param when at default)
 */
export function attachDataTableUrlHandlers(dataTable, defaultPageLength = 10) {
    // Update URL when search changes
    dataTable.on('search.dt', function() {
        updateUrlQueryParam('search', dataTable.search());
    });

    // Update URL when page length changes
    dataTable.on('length.dt', function() {
        const pageLength = dataTable.page.len();
        updateUrlQueryParam('page_length', pageLength === defaultPageLength ? null : pageLength);
    });
}
