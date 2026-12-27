package users

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
)

type User struct {
	ID    string
	Email string
}

type Store struct{ db *sql.DB }

// FindUser returns nil, nil when there is no such user.
func (s *Store) FindUser(id string) (*User, error) {
	var u User
	err := s.db.QueryRow(`SELECT id, email FROM users WHERE id = $1`, id).Scan(&u.ID, &u.Email)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *Store) HandleGetUser(w http.ResponseWriter, r *http.Request) {
	u, err := s.FindUser(r.PathValue("id"))
	if err != nil {
		if strings.Contains(err.Error(), "timeout") {
			http.Error(w, "try again", http.StatusServiceUnavailable)
			return
		}
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	if u == nil {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	_ = json.NewEncoder(w).Encode(u)
}
