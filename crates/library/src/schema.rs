/// `entity` stores the raw server JSON; the remaining tables are derived indexes for querying and search.
/// Foreign references are stored by ID without FK constraints because referenced entities may arrive out of order.
pub const SCHEMA: &str = include_str!("schema.sql");
