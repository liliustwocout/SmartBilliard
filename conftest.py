"""Cấu hình chung cho test."""
from apps.manage_api import security

# Băm mật khẩu ở mức thật tốn ~90 ms mỗi lần và chiếm phần lớn thời gian test. Chỉ test mới dùng mức nhẹ;
# khi chạy thật, hash_password vẫn dùng security._N.
security.hash_password.__kwdefaults__["n"] = 2 ** 4
