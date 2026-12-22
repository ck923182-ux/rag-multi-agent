SELECT
    version(),
    EXISTS (
        SELECT 1
        FROM pg_available_extensions
        WHERE name = 'pg_trgm'
    ) AS pg_trgm_available,
    (
        SELECT default_version
        FROM pg_available_extensions
        WHERE name = 'pg_trgm'
    ) AS pg_trgm_default_version;
