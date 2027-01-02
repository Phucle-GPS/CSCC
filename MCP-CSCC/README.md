# MCP-CSCC – Bóc tách khối lượng từ AutoCAD bằng Claude (dùng cá nhân)

**Kỹ sư vẽ, Claude chỉ đọc**: phân tích bản vẽ AutoCAD đang mở, bóc tách khối lượng, tự cộng và xuất Excel đối chiếu. Mọi lệnh tạo, vẽ, sửa, lưu đều bị khoá. Chạy trên máy bạn, không thu thập dữ liệu; nội dung bản vẽ mà Claude đọc được gửi tới Claude như mọi cuộc trò chuyện khác.

## Cần có
- Windows 10/11 64-bit, **AutoCAD bản đầy đủ** 2021 trở lên (bản LT không tự kết nối được), **Claude Desktop**.
- Internet trong lần cài đầu. Không cần quyền Administrator.

## Cài
1. **Giải nén** cả file zip ra một thư mục.
2. Thoát hẳn Claude (chuột phải biểu tượng ở khay đồng hồ → Quit). Nếu đang dùng bộ cài RDSIC, gỡ kết nối AutoCAD của nó trước.
3. Chạy `MCP-CSCC.bat`, chọn **1**. Windows có thể cảnh báo vì file không có chữ ký số.
4. Mở lại Claude.

## Dùng
1. Mở AutoCAD và một bản vẽ **đã lưu** thành `.dwg`. Lần đầu hãy thử trên **bản sao** và đếm tay vài hạng mục để so.
2. Hỏi Claude, ví dụ: *"Bóc tách khối lượng bản vẽ này"*, rồi *"So với dự toán: đèn LED 100W 25 bộ, cáp ngầm 1.250 m, xuất file đối chiếu"*. Có thể gửi file dự toán vào khung chat.
3. Khi Claude đang nối, dòng lệnh AutoCAD bận. Muốn vẽ tay thì bấm **Esc**; lần sau Claude tự nối lại.
4. Claude làm việc trên bản vẽ đã nối, **không tự chuyển theo tab**. Muốn đổi bản vẽ: bấm Esc ở bản vẽ cũ, rồi mở bản vẽ mới.

## File đối chiếu
Lưu cạnh bản vẽ, tên `<bản vẽ>-khoi-luong-<ngày giờ>.xlsx`:
| Trang | Nội dung |
|---|---|
| **Đối chiếu** | Số bộ theo block, số mét theo layer, m2 hatch. Nhập số dự toán vào cột vàng, Excel tự tính chênh lệch và kết luận |
| **Cảnh báo** | Vẽ trùng, layer tắt, xref, block lồng nhau, đường không đo được |
| **Thuộc tính block** | Đếm theo từng giá trị thuộc tính, vd công suất |
| **Chi tiết** | Từng đối tượng kèm mã và toạ độ để dò lại trong CAD |

- Chỉ tính không gian **Model**. Đối tượng nghi trùng **vẫn được cộng** và được nêu ở Cảnh báo để kỹ sư quyết định.
- Đường cùng layer đều được cộng, kể cả khung, chú thích. Cáp nên nằm trên layer riêng.
- Chiều dài đo trên bản vẽ, chưa gồm độ võng, đầu cáp, hao hụt.
- Đơn vị bản vẽ khai không rõ thì Claude sẽ hỏi mm, cm hay m.
- Mở bằng Excel để thấy cột chênh lệch; bản xem trước trên điện thoại có thể để trống các cột công thức.

## Khi có lỗi
| Hiện tượng | Cách xử lý |
|---|---|
| Không rõ hỏng chỗ nào | `MCP-CSCC.bat` → **2. Kiểm tra** |
| `RECONCILE_REQUIRED` | Lệnh đọc bị ngắt giữa chừng. Lưu, tắt AutoCAD → **3. Gỡ kẹt**, mở lại bản vẽ |
| Không điều khiển được qua COM | Đừng chạy AutoCAD bằng quyền Administrator; đóng hộp thoại đang mở |
| Lỗi với tên thư mục hoặc tên bản vẽ có dấu | Thử lưu vào đường dẫn không dấu, vd `D:\BanVe\` |

## Bên trong
- Mọi thứ nằm ở `C:\CSCC-CAD`, cộng một mục `cscc-autocad` trong cấu hình Claude (có sao lưu trước khi sửa). Không sửa registry hay cấu hình AutoCAD. Mục **4. Gỡ cài đặt** xoá hết.
- `autocad-mcp-d8d537d.zip`: engine mã nguồn mở [puran-water/autocad-mcp](https://github.com/puran-water/autocad-mcp), giấy phép **MIT** (tệp `LICENSE` bên trong), giữ nguyên bản gốc.
- `cscc_cad.py`: phần viết riêng – tự nối vào bản vẽ đang mở, khoá chỉ đọc, đăng ký Claude, kiểm tra, gỡ kẹt.
- `boc_tach.lsp`, `boc_tach.py`: đọc bản vẽ, cộng khối lượng, xuất Excel.
