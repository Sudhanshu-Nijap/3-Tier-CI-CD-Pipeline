const express = require('express');
const mysql = require('mysql2/promise');
const cors = require('cors');
const morgan = require('morgan');
require('dotenv').config();

const app = express();
const port = process.env.PORT || 8080;

// Middleware
app.use(cors());
app.use(morgan('dev'));
app.use(express.json());

// Database configuration
const dbConfig = {
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER || 'skillpulse',
    password: process.env.DB_PASSWORD || 'skillpulse123',
    database: process.env.DB_NAME || 'skillpulse',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
};

let pool;

async function connectWithRetry() {
    console.log('Connecting to MySQL database...');
    for (let i = 0; i < 30; i++) {
        try {
            pool = mysql.createPool(dbConfig);
            // Test connection
            const connection = await pool.getConnection();
            console.log('Connected to MySQL database');
            connection.release();
            return;
        } catch (err) {
            console.log(`Waiting for database... attempt ${i + 1}/30: ${err.message}`);
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }
    console.error('Could not connect to database after 30 attempts.');
    process.exit(1);
}

// Health check
app.get('/health', async (req, res) => {
    try {
        const connection = await pool.getConnection();
        await connection.ping();
        connection.release();
        res.json({ status: 'healthy' });
    } catch (err) {
        res.status(503).json({ status: 'unhealthy', error: err.message });
    }
});

// API Routes
const api = express.Router();

// GET /api/skills - List all skills
api.get('/skills', async (req, res) => {
    try {
        const [rows] = await pool.query(`
            SELECT s.id, s.name, s.category, s.target_hours,
                   COALESCE(SUM(l.hours), 0) as total_hours, s.created_at
            FROM skills s
            LEFT JOIN learning_logs l ON s.id = l.skill_id
            GROUP BY s.id, s.name, s.category, s.target_hours, s.created_at
            ORDER BY s.created_at DESC
        `);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST /api/skills - Create a new skill
api.post('/skills', async (req, res) => {
    const { name, category, target_hours } = req.body;
    if (!name) {
        return res.status(400).json({ error: 'Name is required' });
    }
    try {
        const [result] = await pool.query(
            'INSERT INTO skills (name, category, target_hours) VALUES (?, ?, ?)',
            [name, category || '', target_hours || 0]
        );
        res.status(201).json({ id: result.insertId, message: 'Skill created' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// GET /api/skills/:id - Get a single skill and its logs
api.get('/skills/:id', async (req, res) => {
    const { id } = req.params;
    try {
        const [skillRows] = await pool.query(`
            SELECT s.id, s.name, s.category, s.target_hours,
                   COALESCE(SUM(l.hours), 0) as total_hours, s.created_at
            FROM skills s
            LEFT JOIN learning_logs l ON s.id = l.skill_id
            WHERE s.id = ?
            GROUP BY s.id, s.name, s.category, s.target_hours, s.created_at
        `, [id]);

        if (skillRows.length === 0) {
            return res.status(404).json({ error: 'Skill not found' });
        }

        const [logRows] = await pool.query(
            'SELECT id, skill_id, hours, notes, log_date, created_at FROM learning_logs WHERE skill_id = ? ORDER BY log_date DESC',
            [id]
        );

        res.json({ skill: skillRows[0], logs: logRows });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// DELETE /api/skills/:id - Delete a skill
api.delete('/skills/:id', async (req, res) => {
    const { id } = req.params;
    try {
        const [result] = await pool.query('DELETE FROM skills WHERE id = ?', [id]);
        if (result.affectedRows === 0) {
            return res.status(404).json({ error: 'Skill not found' });
        }
        res.json({ message: 'Skill deleted' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST /api/skills/:id/log - Create a learning log for a skill
api.post('/skills/:id/log', async (req, res) => {
    const skillID = req.params.id;
    const { hours, notes, log_date } = req.body;

    try {
        // Verify skill exists
        const [existsRows] = await pool.query('SELECT 1 FROM skills WHERE id = ?', [skillID]);
        if (existsRows.length === 0) {
            return res.status(404).json({ error: 'Skill not found' });
        }

        const [result] = await pool.query(
            'INSERT INTO learning_logs (skill_id, hours, notes, log_date) VALUES (?, ?, ?, ?)',
            [skillID, hours, notes, log_date]
        );
        res.status(201).json({ id: result.insertId, message: 'Learning session logged' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// GET /api/dashboard - Get dashboard stats
api.get('/dashboard', async (req, res) => {
    try {
        const [[{ totalSkills }]] = await pool.query('SELECT COUNT(*) as totalSkills FROM skills');
        const [[{ totalHours }]] = await pool.query('SELECT COALESCE(SUM(hours), 0) as totalHours FROM learning_logs');
        const [[{ totalLogs }]] = await pool.query('SELECT COUNT(*) as totalLogs FROM learning_logs');

        const [topSkillRows] = await pool.query(`
            SELECT s.name FROM skills s
            LEFT JOIN learning_logs l ON s.id = l.skill_id
            GROUP BY s.id, s.name
            ORDER BY COALESCE(SUM(l.hours), 0) DESC
            LIMIT 1
        `);

        res.json({
            total_skills: totalSkills,
            total_hours: parseFloat(totalHours),
            total_logs: totalLogs,
            top_skill: topSkillRows.length > 0 ? topSkillRows[0].name : 'N/A'
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.use('/api', api);

// Start server after database connection
connectWithRetry().then(() => {
    app.listen(port, () => {
        console.log(`SkillPulse Express API running on port ${port}`);
    });
});
