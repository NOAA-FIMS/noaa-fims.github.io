# Code to get the names and urls of repos that have pkgdown sites and GitHub pages
# enabled and put them in the `fims-packages.yaml` file.
library(dplyr)
library(purrr)
library(gh)
library(tibble)

org <- "NOAA-FIMS"
repos <- gh::gh("/orgs/{org}/repos", org = org, .limit = Inf)
repo_names <- vapply(repos, function(x) x$name, character(1))

results <- map_dfr(repo_names, function(repo) {
  repo_meta <- tryCatch(gh::gh("/repos/{owner}/{repo}", owner = org, repo = repo), error = function(e) NULL)
  branch <- if (!is.null(repo_meta$default_branch)) repo_meta$default_branch else "main"
  tree <- tryCatch(gh::gh("/repos/{owner}/{repo}/git/trees/{tree_sha}?recursive=1", owner = org, repo = repo, tree_sha = branch), error = function(e) NULL)
  pkgdown_exists <- FALSE
  pkgdown_path <- NA
  if (!is.null(tree) && !is.null(tree$tree)) {
    pkgdown_files <- vapply(tree$tree, function(file) file$path, character(1))
    idx <- grep("pkgdown.yml$", pkgdown_files)
    if (length(idx) > 0) {
      pkgdown_exists <- TRUE
      pkgdown_path <- pkgdown_files[idx[1]]
    }
  }
  pages <- tryCatch(gh::gh("/repos/{owner}/{repo}/pages", owner = org, repo = repo), error = function(e) NULL)
  pages_enabled <- !is.null(pages)
  pages_url <- if (!is.null(pages$html_url)) pages$html_url else NA
  tibble(
    repo = repo,
    description = if (!is.null(repo_meta)) repo_meta$description else NA_character_,
    has_pkgdown = pkgdown_exists,
    pkgdown_path = pkgdown_path,
    pages_enabled = pages_enabled,
    github_pages_url = pages_url
  )
})

results_filt <- results |> 
      filter(has_pkgdown, !is.na(github_pages_url)) |>
      filter(repo != "r4MAS") # until told otherwise, I don't see this being used for FIMS directly so I'm excluding it

lines <- readLines("get-started/fims-packages.yaml")

# Find all existing URL lines and extract URLs to compare
existing_urls <- grep("path:", trimws(lines), value = TRUE)
existing_urls <- sub("path:\\s+", "", existing_urls)
existing_urls_trimmed <- sub('^(\\\\")|^(")', "", existing_urls)
existing_urls_trimmed <- sub('(\\\\")$|("$)', "", existing_urls_trimmed)

# Prepare new blocks for new sites only
new_blocks <- character(0)
new_contributors <- character(0)

# Get weight so can add for new entries, the weight determines the order of the packages in the list. 
# This can be changed manually later if you wish for the package order to be different
next_weight <- max(as.numeric(gsub("weight:\\s+", "", grep("weight:", trimws(lines), value = TRUE))))

for (i in seq_len(nrow(results_filt))) {
  site <- results_filt$github_pages_url[i]
  repo <- results_filt$repo[i]
  desc <- results_filt$description[i]
  found <- site %in% existing_urls_trimmed
  if (!is.na(site) && !found) {
    next_weight <- next_weight + 1
    block <- c(
      sprintf("- title: %s", repo),
      sprintf("  weight: %d", next_weight),
      "  description: >",
      sprintf("    %s", ifelse(is.na(desc), "", desc)),
      sprintf("  path: %s", site),
      sprintf("  image: ../images/FIMS_hexlogo.png"),
      sprintf("  categories: []")
    )
    new_blocks <- c(new_blocks, block)
    
    contributors <- tryCatch(
      gh::gh("/repos/{owner}/{repo}/contributors", owner = org, repo = repo, .limit = 1),
      error = function(e) NULL
    )
    if (!is.null(contributors) && length(contributors) > 0) {
      username <- contributors[[1]]$login
      if (!is.null(username)) {
        new_contributors <- c(new_contributors, username)
      }
    }
  }
}

type_line <- grep("^\\s*type:\\s*default", lines)

# If 'type: default' exists, insert before it; else, append at end.
insert_line <- if (length(type_line) > 0) type_line[1] - 1 else length(lines)

if (length(new_blocks) > 0) {
  lines <- append(lines, new_blocks, after = insert_line)
  writeLines(lines, "get-started/fims-packages.yaml")
}

# Save unique contributors
if (length(new_contributors) > 0) {
  new_contributors <- unique(new_contributors)
  cat(paste0("@", new_contributors, collapse = " "), file = "top_contributors.txt")
} else {
  cat("", file = "top_contributors.txt")
}

#### Also append assets/open-in-new-tab.html otherwise it has a hard time differentiating from
# the website pages like https://noaa-fims.github.io/blog which we don't want to open in a new tab
# from FIMS packages like https://noaa-fims.github.io/FIMSRTMB which we do want open in a new tab
newtab_lines <- readLines("assets/open-in-new-tab.html")

start_idx <- grep("^\\s*var forceNewTabPaths = \\[$", newtab_lines)
end_idx <- grep("^\\s*\\];\\s*$", newtab_lines)
end_idx <- end_idx[end_idx > start_idx][1]

path_lines <- newtab_lines[(start_idx + 1):(end_idx - 1)]

paths <- trimws(path_lines)
paths <- sub(",$", "", paths)
paths <- gsub('^"|"$', "", paths)
paths <- gsub("^/|/$", "", paths)

new_titles <- grep("^\\s*- title:\\s*", new_blocks, value = TRUE)
new_titles <- sub("^\\s*- title:\\s*", "", new_titles)
matches <- sapply(paths, function(path_name) {
  any(grepl(path_name, new_titles, fixed = TRUE))
})

if (!any(matches)) {
  new_titles <- paste0('    "/', tolower(new_titles), '/"')
  newtab_lines <- append(newtab_lines, new_titles, after = end_idx - 1)
  writeLines(newtab_lines, "assets/open-in-new-tab.html")
}
