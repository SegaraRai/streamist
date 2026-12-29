/// `entity` holds what the server sent; the other tables are made from it to select and search by.
/// References are kept by ID, since what they name can arrive later.
pub const SCHEMA: &str = include_str!("schema.sql");
